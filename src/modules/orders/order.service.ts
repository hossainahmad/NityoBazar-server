import { randomBytes, randomUUID } from "node:crypto";

import mongoose, { Types, type ClientSession, type HydratedDocument } from "mongoose";
import type { Logger } from "pino";

import { AppError } from "../../lib/app-error.js";
import { CartModel, type CartItem } from "../carts/cart.model.js";
import {
  resolveCartItems,
  type CartSummary,
  type ResolvedCart,
  type ResolvedCartGroup,
} from "../carts/cart.service.js";
import {
  PaymentModel,
  type Payment,
} from "../payments/payment.model.js";
import {
  toPublicPayment,
  type PublicPayment,
} from "../payments/payment.presenter.js";
import {
  initPaymentGateway,
  initStripePaymentGateway,
  restoreCartSnapshot,
} from "../payments/payment.service.js";
import type { SslCommerzGateway } from "../payments/sslcommerz.gateway.js";
import type { StripeGateway } from "../payments/stripe.gateway.js";
import { recordTransaction } from "../payments/transaction.helper.js";
import { ProductModel } from "../products/product.model.js";
import { UserModel } from "../users/user.model.js";
import {
  OrderModel,
  type DeliveryAddress,
  type Order,
  type OrderPaymentStatus,
  type PaymentMethod,
} from "./order.model.js";
import { loadStoreSummaries, presentOrderWithMap, presentOrders } from "./order.mapper.js";
import type { PublicOrder, PublicOrderStore } from "./order.presenter.js";
import { restoreStockForItems } from "./order-stock.js";
import type { CheckoutInput, ListOrdersQuery } from "./order.validation.js";

export interface CheckoutPreview {
  groups: ResolvedCartGroup[];
  summary: CartSummary;
  deliveryAddress: DeliveryAddress;
  paymentMethod: PaymentMethod;
  paymentOptions: {
    cod: true;
    sslcommerz: boolean;
    stripe: boolean;
  };
}

export interface PlaceOrderResult {
  orders: PublicOrder[];
  payment: PublicPayment;
  paymentUrl: string | null;
}

export interface CustomerOrderGroup {
  checkoutGroup: string;
  createdAt: Date;
  paymentMethod: PaymentMethod;
  paymentStatus: OrderPaymentStatus;
  total: number;
  itemCount: number;
  canCancel: boolean;
  orders: PublicOrder[];
  payment: PublicPayment | null;
}

export interface CustomerOrderListResult {
  groups: CustomerOrderGroup[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CustomerOrderOverview {
  totalOrders: number;
  pendingOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  recentOrders: PublicOrder[];
}

export interface OrderServiceDeps {
  sslCommerzGateway: SslCommerzGateway;
  stripeGateway: StripeGateway;
  logger?: Logger;
}

const ACTIVE_ORDER_STATUSES = [
  "pending",
  "confirmed",
  "processing",
  "ready_for_delivery",
  "out_for_delivery",
] as const;

function generateOrderNumber(): string {
  return `ORD-${randomBytes(8).toString("hex").toUpperCase()}`;
}

function generatePaymentNumber(): string {
  return `PAY-${randomBytes(10).toString("hex").toUpperCase()}`;
}

interface CheckoutSnapshot {
  cart: { items: CartItem[] };
  resolved: ResolvedCart;
}

async function buildCheckoutSnapshot(
  userId: string,
  session?: ClientSession | null,
): Promise<CheckoutSnapshot> {
  const cartQuery = CartModel.findOne({ user: userId }).lean();
  if (session) cartQuery.session(session);
  const cart = await cartQuery;

  if (!cart || cart.items.length === 0) {
    throw new AppError(400, "CART_EMPTY", "Your cart is empty.");
  }

  const resolved = await resolveCartItems(cart.items, session);

  const unavailable = resolved.items.filter((item) => !item.available);
  if (unavailable.length > 0) {
    throw new AppError(
      409,
      "CART_ITEMS_UNAVAILABLE",
      "Some items in your cart are no longer available. Please review your cart.",
      {
        items: unavailable.map((item) => ({
          productId: item.productId,
          name: item.product?.name ?? null,
          reason: item.reason,
        })),
      },
    );
  }

  if (resolved.groups.length === 0) {
    throw new AppError(400, "CART_EMPTY", "Your cart is empty.");
  }
  if (resolved.groups.some((group) => !group.store || group.items.length === 0)) {
    throw new AppError(
      409,
      "CART_ITEMS_UNAVAILABLE",
      "Some items in your cart are no longer available. Please review your cart.",
    );
  }

  return { cart: { items: cart.items }, resolved };
}

export async function previewCheckout(
  userId: string,
  input: Pick<CheckoutInput, "deliveryAddress" | "paymentMethod">,
  sslCommerzConfigured: boolean,
  stripeConfigured: boolean,
): Promise<{ preview: CheckoutPreview }> {
  const { resolved } = await buildCheckoutSnapshot(userId);
  return {
    preview: {
      groups: resolved.groups,
      summary: resolved.summary,
      deliveryAddress: input.deliveryAddress,
      paymentMethod: input.paymentMethod,
      paymentOptions: {
        cod: true,
        sslcommerz: sslCommerzConfigured,
        stripe: stripeConfigured,
      },
    },
  };
}

interface CreatedCheckout {
  orders: Array<HydratedDocument<Order>>;
  payment: HydratedDocument<Payment>;
  storeMap: Map<string, PublicOrderStore>;
  cartSnapshot: Array<{ product: Types.ObjectId; quantity: number }>;
}

function storeMapFromGroups(groups: ResolvedCartGroup[]): Map<string, PublicOrderStore> {
  const map = new Map<string, PublicOrderStore>();
  for (const group of groups) {
    if (!group.store) continue;
    map.set(group.store.id, {
      id: group.store.id,
      name: group.store.name,
      slug: group.store.slug,
      logoUrl: group.store.logoUrl,
      address: group.store.address,
      phone: group.store.phone,
    });
  }
  return map;
}

async function compensateFailedInit(
  userId: string,
  payment: Pick<Payment, "_id" | "paymentNumber" | "checkoutGroup" | "customer" | "amount" | "method">,
  cartSnapshot: Array<{ product: Types.ObjectId; quantity: number }>,
): Promise<void> {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const updated = await PaymentModel.findOneAndUpdate(
        { _id: payment._id, status: "pending" },
        { $set: { status: "failed", failureReason: "Could not start the payment." } },
        { session, returnDocument: "after" },
      );

      if (!updated) return;

      const orders = await OrderModel.find({ checkoutGroup: payment.checkoutGroup })
        .session(session)
        .lean();
      const pendingOrders = orders.filter((order) => order.status === "pending");
      const now = new Date();

      if (pendingOrders.length > 0) {
        await OrderModel.updateMany(
          {
            _id: mongoose.trusted({ $in: pendingOrders.map((order) => order._id) }),
            status: "pending",
          },
          {
            $set: {
              status: "cancelled",
              paymentStatus: "failed",
              cancelReason: "Payment could not be started.",
            },
            $push: {
              statusHistory: {
                status: "cancelled",
                at: now,
                by: null,
                note: "Payment could not be started.",
              },
            },
          },
          { session },
        );
        await restoreStockForItems(
          pendingOrders.flatMap((order) => order.items),
          session,
        );
      }

      await recordTransaction({
        transactionId: `${payment.paymentNumber}-INIT-FAILED`,
        payment: payment._id,
        checkoutGroup: payment.checkoutGroup,
        orderNumbers: orders.map((order) => order.orderNumber),
        customer: payment.customer,
        amount: payment.amount,
        method: payment.method,
        status: "failed",
        providerStatus: "initialization_failed",
        rawMeta: { reason: "payment_initialization_failed" },
        session,
      });

      await restoreCartSnapshot(userId, cartSnapshot, session);
    });
  } finally {
    await session.endSession();
  }
}

export async function placeOrder(
  userId: string,
  input: Pick<CheckoutInput, "deliveryAddress" | "paymentMethod">,
  deps: OrderServiceDeps,
): Promise<PlaceOrderResult> {
  const { sslCommerzGateway, stripeGateway, logger } = deps;

  const gatewayConfigured =
    input.paymentMethod === "sslcommerz"
      ? sslCommerzGateway.configured
      : input.paymentMethod === "stripe"
        ? stripeGateway.configured
        : true;
  if (!gatewayConfigured) {
    throw new AppError(
      503,
      "PAYMENT_NOT_CONFIGURED",
      "Online payments are not configured on this server.",
    );
  }

  const user = await UserModel.findById(userId).select({ name: 1, email: 1 }).lean();
  if (!user) {
    throw new AppError(404, "PROFILE_NOT_FOUND", "Your profile could not be found.");
  }

  const session = await mongoose.startSession();
  let created: CreatedCheckout;

  try {
    created = await session.withTransaction(async () => {
      const snapshot = await buildCheckoutSnapshot(userId, session);
      const customerId = new Types.ObjectId(userId);
      const now = new Date();
      const checkoutGroup = randomUUID();
      const paymentNumber = generatePaymentNumber();

      // Atomic conditional decrements; any failure aborts the whole checkout.
      for (const item of snapshot.resolved.items) {
        if (!item.product) {
          throw new AppError(409, "CART_ITEMS_UNAVAILABLE", "Some items in your cart are no longer available.");
        }

        const updated = await ProductModel.findOneAndUpdate(
          {
            _id: new Types.ObjectId(item.productId),
            isActive: true,
            stock: mongoose.trusted({ $gte: item.quantity }),
          },
          { $inc: { stock: -item.quantity } },
          { session, returnDocument: "after" },
        ).lean();

        if (!updated) {
          const latest = await ProductModel.findById(item.productId).session(session).lean();
          const availableQuantity = Math.max(0, latest?.stock ?? 0);
          throw new AppError(
            409,
            "INSUFFICIENT_STOCK",
            availableQuantity <= 0
              ? `${item.product.name} is out of stock.`
              : `Only ${availableQuantity} of ${item.product.name} available.`,
            { productId: item.productId, availableQuantity },
          );
        }
      }

      const createdOrders: Array<HydratedDocument<Order>> = [];
      for (const group of snapshot.resolved.groups) {
        if (!group.store) {
          throw new AppError(409, "CART_ITEMS_UNAVAILABLE", "Some items in your cart are no longer available.");
        }

        const order = new OrderModel({
          orderNumber: generateOrderNumber(),
          checkoutGroup,
          customer: customerId,
          store: new Types.ObjectId(group.store.id),
          items: group.items.map((item) => {
            if (!item.product) {
              throw new AppError(409, "CART_ITEMS_UNAVAILABLE", "Some items in your cart are no longer available.");
            }
            return {
              product: new Types.ObjectId(item.productId),
              name: item.product.name,
              image: item.product.image,
              unit: item.product.unit,
              regularPrice: item.product.regularPrice,
              unitPrice: item.product.effectivePrice,
              quantity: item.quantity,
              lineTotal: item.lineTotal,
            };
          }),
          subtotal: group.summary.subtotal,
          discountTotal: group.summary.discountTotal,
          deliveryCharge: group.summary.deliveryCharge,
          total: group.summary.total,
          deliveryAddress: {
            name: input.deliveryAddress.name,
            phone: input.deliveryAddress.phone,
            address: input.deliveryAddress.address,
            ...(input.deliveryAddress.city ? { city: input.deliveryAddress.city } : {}),
            ...(input.deliveryAddress.note ? { note: input.deliveryAddress.note } : {}),
          },
          paymentMethod: input.paymentMethod,
          paymentStatus: "unpaid",
          status: "pending",
          statusHistory: [
            {
              status: "pending",
              at: now,
              by: customerId,
              note: "Order placed",
            },
          ],
        });
        await order.save({ session });
        createdOrders.push(order);
      }

      const payment = new PaymentModel({
        paymentNumber,
        checkoutGroup,
        customer: customerId,
        method: input.paymentMethod,
        provider: input.paymentMethod,
        amount: snapshot.resolved.summary.total,
        status: "pending",
      });
      await payment.save({ session });

      await recordTransaction({
        transactionId: `${paymentNumber}-INIT`,
        payment: payment._id,
        checkoutGroup,
        orderNumbers: createdOrders.map((order) => order.orderNumber),
        customer: customerId,
        amount: payment.amount,
        method: payment.method,
        status: "initiated",
        providerStatus: input.paymentMethod === "cod" ? "cash_on_delivery" : "gateway_pending",
        occurredAt: now,
        rawMeta: null,
        session,
      });

      await CartModel.updateOne(
        { user: customerId },
        { $set: { items: [] } },
        { session },
      );

      return {
        orders: createdOrders,
        payment,
        storeMap: storeMapFromGroups(snapshot.resolved.groups),
        cartSnapshot: snapshot.cart.items.map((item) => ({
          product: new Types.ObjectId(item.product),
          quantity: item.quantity,
        })),
      };
    });
  } finally {
    await session.endSession();
  }

  if (input.paymentMethod === "cod") {
    return {
      orders: created.orders.map((order) =>
        presentOrderWithMap(order.toObject(), created.storeMap),
      ),
      payment: toPublicPayment(created.payment.toObject()),
      paymentUrl: null,
    };
  }

  let paymentUrl: string;
  try {
    paymentUrl =
      input.paymentMethod === "sslcommerz"
        ? await initPaymentGateway(
            created.payment.toObject(),
            created.orders.map((order) => order.toObject()),
            user,
            sslCommerzGateway,
          )
        : await initStripePaymentGateway(created.payment.toObject(), user, stripeGateway);
  } catch (error) {
    logger?.warn(
      {
        paymentNumber: created.payment.paymentNumber,
        error: error instanceof Error ? error.message : "Unknown payment initialization error",
      },
      "Payment gateway initialization failed; compensating checkout",
    );
    await compensateFailedInit(
      userId,
      {
        _id: created.payment._id,
        paymentNumber: created.payment.paymentNumber,
        checkoutGroup: created.payment.checkoutGroup,
        customer: created.payment.customer,
        amount: created.payment.amount,
        method: created.payment.method,
      },
      created.cartSnapshot,
    );
    throw new AppError(
      502,
      "PAYMENT_INIT_FAILED",
      "We could not start the payment. Please try again.",
    );
  }

  return {
    orders: created.orders.map((order) =>
      presentOrderWithMap(order.toObject(), created.storeMap),
    ),
    payment: toPublicPayment(created.payment.toObject()),
    paymentUrl,
  };
}

interface RawOrderGroup {
  _id: string;
  orders: Order[];
  createdAt: Date;
  total: number;
  itemCount: number;
}

interface RawOrderGroupsFacet {
  items: RawOrderGroup[];
  totalCount: Array<{ count: number }>;
}

export async function listCustomerOrders(
  userId: string,
  query: ListOrdersQuery,
): Promise<CustomerOrderListResult> {
  const customer = new Types.ObjectId(userId);
  const skip = (query.page - 1) * query.limit;

  const [facet] = await OrderModel.aggregate<RawOrderGroupsFacet>([
    { $match: { customer } },
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $group: {
        _id: "$checkoutGroup",
        orders: { $push: "$$ROOT" },
        createdAt: { $max: "$createdAt" },
        total: { $sum: "$total" },
        itemCount: { $sum: { $sum: "$items.quantity" } },
      },
    },
    {
      $set: {
        orders: {
          $sortArray: {
            input: "$orders",
            sortBy: { createdAt: 1, _id: 1 },
          },
        },
      },
    },
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $facet: {
        items: [{ $skip: skip }, { $limit: query.limit }],
        totalCount: [{ $count: "count" }],
      },
    },
  ]);

  const items = facet?.items ?? [];
  const total = facet?.totalCount[0]?.count ?? 0;
  const checkoutGroups = items.map((group) => group._id);

  const [storeMap, payments] = await Promise.all([
    loadStoreSummaries(items.flatMap((group) => group.orders.map((order) => order.store))),
    checkoutGroups.length > 0
      ? PaymentModel.find({
          customer,
          checkoutGroup: mongoose.trusted({ $in: checkoutGroups }),
        })
          .sort({ createdAt: 1 })
          .lean()
      : Promise.resolve([]),
  ]);

  const paymentMap = new Map<string, Payment>();
  for (const payment of payments) {
    if (!paymentMap.has(payment.checkoutGroup)) {
      paymentMap.set(payment.checkoutGroup, payment);
    }
  }

  const groups: CustomerOrderGroup[] = items.map((group) => {
    const orders = group.orders.map((order) =>
      presentOrderWithMap(order as Parameters<typeof presentOrderWithMap>[0], storeMap),
    );
    const payment = paymentMap.get(group._id);

    return {
      checkoutGroup: group._id,
      createdAt: group.createdAt,
      paymentMethod: orders[0]?.paymentMethod ?? "cod",
      paymentStatus: orders[0]?.paymentStatus ?? "unpaid",
      total: group.total,
      itemCount: group.itemCount,
      canCancel: orders.length > 0 && orders.every((order) => order.status === "pending"),
      orders,
      payment: payment ? toPublicPayment(payment) : null,
    };
  });

  return {
    groups,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getCustomerOrderOverview(
  userId: string,
): Promise<{ overview: CustomerOrderOverview }> {
  const customer = new Types.ObjectId(userId);

  const [facet] = await OrderModel.aggregate<{
    totalOrders: Array<{ count: number }>;
    pendingOrders: Array<{ count: number }>;
    completedOrders: Array<{ count: number }>;
    cancelledOrders: Array<{ count: number }>;
    recentOrders: Order[];
  }>([
    { $match: { customer } },
    {
      $facet: {
        totalOrders: [{ $count: "count" }],
        pendingOrders: [
          { $match: { status: { $in: [...ACTIVE_ORDER_STATUSES] } } },
          { $count: "count" },
        ],
        completedOrders: [{ $match: { status: "delivered" } }, { $count: "count" }],
        cancelledOrders: [{ $match: { status: "cancelled" } }, { $count: "count" }],
        recentOrders: [{ $sort: { createdAt: -1, _id: -1 } }, { $limit: 5 }],
      },
    },
  ]);

  return {
    overview: {
      totalOrders: facet?.totalOrders[0]?.count ?? 0,
      pendingOrders: facet?.pendingOrders[0]?.count ?? 0,
      completedOrders: facet?.completedOrders[0]?.count ?? 0,
      cancelledOrders: facet?.cancelledOrders[0]?.count ?? 0,
      recentOrders: await presentOrders(
        (facet?.recentOrders ?? []) as Parameters<typeof presentOrders>[0],
      ),
    },
  };
}

export async function getCustomerOrder(
  userId: string,
  orderId: string,
): Promise<{ order: PublicOrder; payment: PublicPayment | null }> {
  const customer = new Types.ObjectId(userId);
  const order = await OrderModel.findOne({ _id: orderId, customer }).lean();
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const payment = await PaymentModel.findOne({
    checkoutGroup: order.checkoutGroup,
    customer,
  }).lean();
  const [publicOrder] = await presentOrders([
    order as Parameters<typeof presentOrders>[0][number],
  ]);

  if (!publicOrder) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  return {
    order: publicOrder,
    payment: payment ? toPublicPayment(payment) : null,
  };
}

export async function cancelCustomerOrder(
  userId: string,
  orderId: string,
  reason?: string,
): Promise<{ orders: PublicOrder[]; payment: PublicPayment | null }> {
  const customerId = new Types.ObjectId(userId);
  const target = await OrderModel.findOne({ _id: orderId, customer: customerId })
    .select({ checkoutGroup: 1 })
    .lean();
  if (!target) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const session = await mongoose.startSession();
  let checkoutGroup: string;

  try {
    checkoutGroup = await session.withTransaction(async () => {
      const orders = await OrderModel.find({
        checkoutGroup: target.checkoutGroup,
        customer: customerId,
      }).session(session);

      if (orders.length === 0) {
        throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
      }
      if (orders.some((order) => order.status !== "pending")) {
        throw new AppError(
          409,
          "ORDER_NOT_CANCELLABLE",
          "This order can no longer be cancelled because it is already being processed or completed.",
        );
      }

      const now = new Date();
      const note = reason ?? "Cancelled by customer.";
      const method = orders[0]?.paymentMethod ?? "cod";
      const payment = await PaymentModel.findOne({
        checkoutGroup: target.checkoutGroup,
        customer: customerId,
      }).session(session);

      let orderPaymentStatus: OrderPaymentStatus;
      let paymentCancelled = false;

      if (method === "cod") {
        orderPaymentStatus = "unpaid";
        if (payment && payment.status === "pending") {
          payment.status = "cancelled";
          payment.failureReason = note;
          await payment.save({ session });
          paymentCancelled = true;
        }
      } else if (payment?.status === "paid") {
        // Phase 5 records the refund request; the actual refund happens later.
        orderPaymentStatus = "refund_pending";
      } else {
        orderPaymentStatus = "failed";
        if (payment && payment.status === "pending") {
          payment.status = "cancelled";
          payment.failureReason = note;
          await payment.save({ session });
          paymentCancelled = true;
        }
      }

      const updateResult = await OrderModel.updateMany(
        {
          _id: mongoose.trusted({ $in: orders.map((order) => order._id) }),
          status: "pending",
        },
        {
          $set: {
            status: "cancelled",
            paymentStatus: orderPaymentStatus,
            cancelledBy: customerId,
            cancelReason: reason ?? null,
          },
          $push: {
            statusHistory: {
              status: "cancelled",
              at: now,
              by: customerId,
              note,
            },
          },
        },
        { session },
      );

      if (updateResult.modifiedCount !== orders.length) {
        throw new AppError(
          409,
          "ORDER_NOT_CANCELLABLE",
          "This order can no longer be cancelled because its status changed.",
        );
      }

      await restoreStockForItems(
        orders.flatMap((order) => order.items),
        session,
      );

      if (payment && paymentCancelled) {
        await recordTransaction({
          transactionId: `${payment.paymentNumber}-CANCELLED`,
          payment: payment._id,
          checkoutGroup: payment.checkoutGroup,
          orderNumbers: orders.map((order) => order.orderNumber),
          customer: customerId,
          amount: payment.amount,
          method: payment.method,
          status: "cancelled",
          providerStatus: "customer_cancelled",
          rawMeta: { reason: reason ?? null },
          session,
        });
      }

      return target.checkoutGroup;
    });
  } finally {
    await session.endSession();
  }

  const updatedOrders = await OrderModel.find({ checkoutGroup, customer: customerId })
    .sort({ createdAt: 1 })
    .lean();
  const payment = await PaymentModel.findOne({ checkoutGroup, customer: customerId }).lean();

  return {
    orders: await presentOrders(
      updatedOrders as Parameters<typeof presentOrders>[0],
    ),
    payment: payment ? toPublicPayment(payment) : null,
  };
}
