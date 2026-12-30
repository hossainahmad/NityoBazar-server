import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PasswordResetTokenModel } from "../../src/modules/auth/password-reset-token.model.js";
import { SessionModel } from "../../src/modules/auth/session.model.js";
import { CartModel } from "../../src/modules/carts/cart.model.js";
import { CategoryModel } from "../../src/modules/categories/category.model.js";
import { OrderModel } from "../../src/modules/orders/order.model.js";
import { PaymentModel } from "../../src/modules/payments/payment.model.js";
import { TransactionModel } from "../../src/modules/payments/transaction.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { StoreModel } from "../../src/modules/stores/store.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

type IndexTuple = [Record<string, unknown>, Record<string, unknown>];

function getIndexes(model: { schema: unknown }): IndexTuple[] {
  const schema = model.schema as { indexes(): IndexTuple[] };
  return schema.indexes();
}

function indexOptions(model: { schema: unknown }, fields: Record<string, unknown>): Record<string, unknown> {
  const match = getIndexes(model).find(([keys]) => JSON.stringify(keys) === JSON.stringify(fields));
  if (!match) throw new Error(`Expected index on ${JSON.stringify(fields)}`);
  return match[1];
}

async function validationErrorOf(operation: Promise<unknown>): Promise<mongoose.Error.ValidationError> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) return error;
    throw error;
  }
  throw new Error("Expected validation to fail");
}

async function duplicateKeyOf(operation: Promise<unknown>): Promise<number> {
  try {
    await operation;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "number") return code;
    throw error;
  }
  throw new Error("Expected a duplicate key error");
}

describe("Mongoose models", () => {
  beforeAll(async () => {
    await connectTestDatabase("models");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("indexes (ADR-06)", () => {
    it("User: unique email, partial unique googleId, role/status/createdAt", () => {
      expect(indexOptions(UserModel, { email: 1 })).toMatchObject({ unique: true });
      expect(indexOptions(UserModel, { googleId: 1 })).toMatchObject({
        unique: true,
        partialFilterExpression: { googleId: { $type: "string" } },
      });
      expect(getIndexes(UserModel).some(([keys]) => JSON.stringify(keys) === JSON.stringify({ role: 1, status: 1, createdAt: -1 }))).toBe(true);
    });

    it("Session and PasswordResetToken: unique hash indexes and TTL expiry indexes", async () => {
      expect(indexOptions(SessionModel, { refreshTokenHash: 1 })).toBeDefined();
      expect(indexOptions(SessionModel, { expiresAt: 1 })).toMatchObject({ expireAfterSeconds: 0 });
      expect(indexOptions(SessionModel, { user: 1, revokedAt: 1 })).toBeDefined();

      expect(indexOptions(PasswordResetTokenModel, { tokenHash: 1 })).toMatchObject({ unique: true });
      expect(indexOptions(PasswordResetTokenModel, { expiresAt: 1 })).toMatchObject({ expireAfterSeconds: 0 });
      expect(indexOptions(PasswordResetTokenModel, { user: 1 })).toBeDefined();

      // TTL options reach MongoDB itself as well.
      const sessionIndexes = await SessionModel.collection.indexes();
      expect(sessionIndexes.find((index) => index.name === "expiresAt_ttl")?.expireAfterSeconds).toBe(0);
    });

    it("Store and Category: unique slugs, partial unique manager, listing indexes", () => {
      expect(indexOptions(StoreModel, { slug: 1 })).toMatchObject({ unique: true });
      expect(indexOptions(StoreModel, { manager: 1 })).toMatchObject({
        unique: true,
        partialFilterExpression: { manager: { $type: "objectId" } },
      });
      expect(indexOptions(StoreModel, { isActive: 1 })).toBeDefined();

      expect(indexOptions(CategoryModel, { slug: 1 })).toMatchObject({ unique: true });
      expect(indexOptions(CategoryModel, { isActive: 1, sortOrder: 1 })).toBeDefined();
    });

    it("Product: unique slug, weighted text index and query indexes", () => {
      expect(indexOptions(ProductModel, { slug: 1 })).toMatchObject({ unique: true });
      expect(indexOptions(ProductModel, { name: "text", description: "text" })).toMatchObject({
        weights: { name: 10, description: 3 },
      });
      for (const fields of [
        { store: 1, isActive: 1 },
        { category: 1, isActive: 1 },
        { regularPrice: 1 },
        { stock: 1 },
        { createdAt: -1 },
      ]) {
        expect(indexOptions(ProductModel, fields)).toBeDefined();
      }
    });

    it("Cart: unique per user and lookup by product", () => {
      expect(indexOptions(CartModel, { user: 1 })).toMatchObject({ unique: true });
      expect(indexOptions(CartModel, { "items.product": 1 })).toBeDefined();
    });

    it("Order: unique number and lifecycle/query indexes", () => {
      expect(indexOptions(OrderModel, { orderNumber: 1 })).toMatchObject({ unique: true });
      for (const fields of [
        { checkoutGroup: 1 },
        { customer: 1, createdAt: -1 },
        { store: 1, status: 1 },
        { store: 1, createdAt: -1 },
        { store: 1, paymentStatus: 1 },
        { status: 1, createdAt: -1 },
      ]) {
        expect(indexOptions(OrderModel, fields)).toBeDefined();
      }
    });

    it("Payment and Transaction: unique numbers/ids and audit indexes", () => {
      expect(indexOptions(PaymentModel, { paymentNumber: 1 })).toMatchObject({ unique: true });
      for (const fields of [{ checkoutGroup: 1 }, { customer: 1, createdAt: -1 }, { status: 1, createdAt: -1 }]) {
        expect(indexOptions(PaymentModel, fields)).toBeDefined();
      }

      expect(indexOptions(TransactionModel, { transactionId: 1 })).toMatchObject({ unique: true });
      for (const fields of [
        { customer: 1, occurredAt: -1 },
        { status: 1 },
        { occurredAt: -1 },
        { payment: 1 },
      ]) {
        expect(indexOptions(TransactionModel, fields)).toBeDefined();
      }
    });
  });

  describe("User", () => {
    it("applies defaults, lowercases email and hides passwordHash by default", async () => {
      const created = await UserModel.create({ name: "Rahim Uddin", email: "Rahim@Example.COM", passwordHash: "hashed-value" });

      expect(created.email).toBe("rahim@example.com");
      expect(created.role).toBe("customer");
      expect(created.status).toBe("active");
      expect(created.provider).toBe("local");
      expect(created.tokenVersion).toBe(0);
      expect(created.addresses).toEqual([]);

      const withoutHash = await UserModel.findOne({ email: "rahim@example.com" });
      expect(withoutHash?.passwordHash).toBeUndefined();

      const withHash = await UserModel.findOne({ email: "rahim@example.com" }).select("+passwordHash");
      expect(withHash?.passwordHash).toBe("hashed-value");
    });

    it("rejects invalid email, role, status and short names", async () => {
      const error = await validationErrorOf(
        new UserModel({ name: "A", email: "not-an-email", role: "superuser", status: "banned" }).validate(),
      );

      expect(Object.keys(error.errors).sort()).toEqual(["email", "name", "role", "status"]);
    });

    it("validates delivery addresses", async () => {
      const valid = new UserModel({
        name: "Rahim Uddin",
        email: "rahim@example.com",
        addresses: [
          { label: "Home", recipient: "Rahim", phone: "01700000000", address: "House 1, Dhanmondi", city: "Dhaka", isDefault: true },
        ],
      });
      await expect(valid.validate()).resolves.toBeUndefined();

      const invalid = new UserModel({
        name: "Rahim Uddin",
        email: "rahim@example.com",
        addresses: [{ label: "Home", address: "House 1, Dhanmondi" }],
      });
      const error = await validationErrorOf(invalid.validate());
      expect(Object.keys(error.errors)).toEqual(expect.arrayContaining(["addresses.0.recipient", "addresses.0.phone"]));
    });

    it("enforces unique email (case-insensitive) and partial unique googleId", async () => {
      await UserModel.create({ name: "First User", email: "user@example.com" });
      const duplicate = await duplicateKeyOf(UserModel.create({ name: "Second User", email: "USER@EXAMPLE.COM" }));
      expect(duplicate).toBe(11000);

      // Multiple accounts without a googleId are allowed (partial index).
      await UserModel.create({ name: "Third User", email: "third@example.com" });
      await UserModel.create({ name: "Fourth User", email: "fourth@example.com" });

      await UserModel.create({ name: "Google One", email: "g1@example.com", provider: "google", googleId: "google-sub-1" });
      const duplicateGoogle = await duplicateKeyOf(
        UserModel.create({ name: "Google Two", email: "g2@example.com", provider: "google", googleId: "google-sub-1" }),
      );
      expect(duplicateGoogle).toBe(11000);
    });
  });

  describe("Store and Category", () => {
    const storeInput = { name: "Dhanmondi Fresh", slug: "dhanmondi-fresh", address: "Road 27, Dhanmondi", phone: "01700000000" };

    it("applies store defaults and validates slugs", async () => {
      const store = await StoreModel.create(storeInput);
      expect(store.isActive).toBe(true);
      expect(store.manager).toBeNull();

      const error = await validationErrorOf(new StoreModel({ ...storeInput, slug: "Bad Slug!" }).validate());
      expect(error.errors.slug).toBeDefined();
    });

    it("enforces unique store slug and partial unique manager assignment", async () => {
      const manager = new Types.ObjectId();
      const otherManager = new Types.ObjectId();

      await StoreModel.create({ ...storeInput, manager });
      expect(await duplicateKeyOf(StoreModel.create({ ...storeInput, name: "Duplicate Slug Store" }))).toBe(11000);
      expect(
        await duplicateKeyOf(StoreModel.create({ ...storeInput, slug: "another-store", manager })),
      ).toBe(11000);

      // Unassigned stores (manager: null) are not constrained by the partial index.
      await StoreModel.create({ ...storeInput, slug: "unassigned-one" });
      await StoreModel.create({ ...storeInput, slug: "unassigned-two" });
      await StoreModel.create({ ...storeInput, slug: "assigned-other", manager: otherManager });
      expect(await StoreModel.countDocuments()).toBe(4);
    });

    it("applies category defaults and validates sort order and unique slug", async () => {
      const category = await CategoryModel.create({ name: "Rice & Grains", slug: "rice-grains" });
      expect(category.isActive).toBe(true);
      expect(category.sortOrder).toBe(0);

      const negative = await validationErrorOf(new CategoryModel({ name: "Bad", slug: "bad", sortOrder: -1 }).validate());
      expect(negative.errors.sortOrder).toBeDefined();
      const fractional = await validationErrorOf(new CategoryModel({ name: "Bad", slug: "bad", sortOrder: 1.5 }).validate());
      expect(fractional.errors.sortOrder).toBeDefined();

      expect(await duplicateKeyOf(CategoryModel.create({ name: "Duplicate", slug: "rice-grains" }))).toBe(11000);
    });
  });

  describe("Product", () => {
    function productInput(overrides: Record<string, unknown> = {}) {
      return {
        store: new Types.ObjectId(),
        category: new Types.ObjectId(),
        name: "Miniket Rice",
        slug: "miniket-rice-1kg",
        description: "Premium aromatic miniket rice sourced from Rajshahi farmers.",
        images: ["https://res.cloudinary.com/demo/image/upload/sample.jpg"],
        unit: "1 kg",
        regularPrice: 8500,
        ...overrides,
      };
    }

    it("applies defaults and accepts valid discounted pricing", async () => {
      const product = await ProductModel.create(productInput());
      expect(product.stock).toBe(0);
      expect(product.lowStockThreshold).toBe(10);
      expect(product.discountedPrice).toBeNull();
      expect(product.isActive).toBe(true);

      const discounted = await ProductModel.create(productInput({ slug: "discounted-rice", discountedPrice: 7900 }));
      expect(discounted.discountedPrice).toBe(7900);

      const free = await ProductModel.create(productInput({ slug: "free-sample", regularPrice: 0, discountedPrice: 0 }));
      expect(free.regularPrice).toBe(0);
    });

    it("rejects negative, fractional and inconsistent prices", async () => {
      const negative = await validationErrorOf(new ProductModel(productInput({ regularPrice: -1 })).validate());
      expect(negative.errors.regularPrice).toBeDefined();

      const fractional = await validationErrorOf(new ProductModel(productInput({ regularPrice: 99.5 })).validate());
      expect(fractional.errors.regularPrice).toBeDefined();

      const aboveRegular = await validationErrorOf(new ProductModel(productInput({ discountedPrice: 9000 })).validate());
      expect(aboveRegular.errors.discountedPrice?.message).toBe(
        "Discounted price cannot be greater than the regular price.",
      );

      const fractionalDiscount = await validationErrorOf(new ProductModel(productInput({ discountedPrice: 8000.5 })).validate());
      expect(fractionalDiscount.errors.discountedPrice?.message).toBe(
        "Discounted price must be an integer number of poisha.",
      );
    });

    it("rejects invalid stock, images, description and slug", async () => {
      const error = await validationErrorOf(
        new ProductModel(
          productInput({
            stock: -5,
            description: "short",
            slug: "Invalid Slug!",
            images: Array.from({ length: 7 }, (_, index) => `https://res.cloudinary.com/demo/image/upload/${index}.jpg`),
          }),
        ).validate(),
      );
      expect(Object.keys(error.errors)).toEqual(expect.arrayContaining(["stock", "description", "slug", "images"]));

      const badUrl = await validationErrorOf(
        new ProductModel(productInput({ images: ["ftp://example.com/image.jpg"] })).validate(),
      );
      expect(Object.keys(badUrl.errors).some((key) => key === "images" || key.startsWith("images."))).toBe(true);

      const huge = await validationErrorOf(
        new ProductModel(productInput({ regularPrice: 100_000_001 })).validate(),
      );
      expect(huge.errors.regularPrice).toBeDefined();
    });

    it("enforces unique product slug", async () => {
      await ProductModel.create(productInput());
      expect(await duplicateKeyOf(ProductModel.create(productInput()))).toBe(11000);
    });
  });

  describe("Cart", () => {
    it("validates quantities and enforces one cart per user", async () => {
      const user = new Types.ObjectId();
      const product = new Types.ObjectId();

      const cart = await CartModel.create({ user, items: [{ product, quantity: 2 }] });
      expect(cart.items).toHaveLength(1);

      for (const quantity of [0, 100, 1.5]) {
        const error = await validationErrorOf(
          new CartModel({ user: new Types.ObjectId(), items: [{ product, quantity }] }).validate(),
        );
        expect(error.errors["items.0.quantity"]).toBeDefined();
      }

      expect(await duplicateKeyOf(CartModel.create({ user, items: [] }))).toBe(11000);
    });
  });

  describe("Order", () => {
    function orderInput(overrides: Record<string, unknown> = {}) {
      return {
        orderNumber: "NB-20261227-ABC123",
        checkoutGroup: "11111111-1111-4111-8111-111111111111",
        customer: new Types.ObjectId(),
        store: new Types.ObjectId(),
        items: [
          {
            product: new Types.ObjectId(),
            name: "Miniket Rice",
            image: null,
            unit: "1 kg",
            regularPrice: 8000,
            unitPrice: 7500,
            quantity: 2,
            lineTotal: 15000,
          },
        ],
        subtotal: 16000,
        discountTotal: 1000,
        deliveryCharge: 6000,
        total: 21000,
        deliveryAddress: { name: "Rahim", phone: "01700000000", address: "House 1, Road 2, Dhanmondi", city: "Dhaka" },
        paymentMethod: "cod" as const,
        ...overrides,
      };
    }

    it("applies status defaults and stores a valid order", async () => {
      const order = await OrderModel.create(orderInput());

      expect(order.status).toBe("pending");
      expect(order.paymentStatus).toBe("unpaid");
      expect(order.statusHistory).toEqual([]);
      expect(order.cancelledBy).toBeNull();
      expect(order.cancelReason).toBeNull();
      expect(order.total).toBe(21000);
    });

    it("rejects empty items, invalid money values, enums and address", async () => {
      const error = await validationErrorOf(
        new OrderModel(
          orderInput({
            items: [],
            total: -1,
            discountTotal: 10.5,
            status: "shipped",
            paymentMethod: "card",
            paymentStatus: "bogus",
            deliveryAddress: { name: "Rahim", address: "Dhanmondi" },
          }),
        ).validate(),
      );
      expect(Object.keys(error.errors)).toEqual(
        expect.arrayContaining(["items", "total", "discountTotal", "status", "paymentMethod", "paymentStatus"]),
      );
      expect(Object.keys(error.errors).some((key) => key.startsWith("deliveryAddress"))).toBe(true);
    });

    it("validates status history entries and supports every lifecycle status", async () => {
      const valid = new OrderModel(
        orderInput({
          status: "ready_for_delivery",
          paymentStatus: "paid",
          paymentMethod: "sslcommerz",
          statusHistory: [{ status: "pending", at: new Date() }, { status: "confirmed", at: new Date(), note: "Verified" }],
        }),
      );
      await expect(valid.validate()).resolves.toBeUndefined();

      const invalid = await validationErrorOf(
        new OrderModel(orderInput({ statusHistory: [{ status: "teleported", at: new Date() }] })).validate(),
      );
      expect(invalid.errors["statusHistory.0.status"]).toBeDefined();
    });

    it("enforces unique order numbers", async () => {
      await OrderModel.create(orderInput());
      expect(await duplicateKeyOf(OrderModel.create(orderInput()))).toBe(11000);
    });
  });

  describe("Payment and Transaction", () => {
    function paymentInput(overrides: Record<string, unknown> = {}) {
      return {
        paymentNumber: "PAY-20261227-000001",
        checkoutGroup: "11111111-1111-4111-8111-111111111111",
        customer: new Types.ObjectId(),
        method: "sslcommerz" as const,
        provider: "sslcommerz",
        amount: 21000,
        ...overrides,
      };
    }

    function transactionInput(overrides: Record<string, unknown> = {}) {
      return {
        payment: new Types.ObjectId(),
        checkoutGroup: "11111111-1111-4111-8111-111111111111",
        orderNumbers: ["NB-20261227-ABC123"],
        customer: new Types.ObjectId(),
        transactionId: "TXN-20261227-000001",
        amount: 21000,
        method: "sslcommerz" as const,
        status: "initiated" as const,
        ...overrides,
      };
    }

    it("applies payment defaults, stores sanitized provider data and enforces unique numbers", async () => {
      const payment = await PaymentModel.create(paymentInput({ rawValidated: { status: "VALID", amount: "210.00" } }));
      expect(payment.status).toBe("pending");
      expect(payment.providerRef).toBeNull();
      expect(payment.paidAt).toBeNull();
      expect(payment.rawValidated).toEqual({ status: "VALID", amount: "210.00" });

      expect(await duplicateKeyOf(PaymentModel.create(paymentInput()))).toBe(11000);
    });

    it("rejects invalid payment enums and amounts", async () => {
      const error = await validationErrorOf(
        new PaymentModel(paymentInput({ method: "wallet", status: "completed", amount: -5 })).validate(),
      );
      expect(Object.keys(error.errors)).toEqual(expect.arrayContaining(["method", "status", "amount"]));

      const fractional = await validationErrorOf(new PaymentModel(paymentInput({ amount: 100.5 })).validate());
      expect(fractional.errors.amount).toBeDefined();
    });

    it("applies transaction defaults and validates status, method and amount", async () => {
      const transaction = await TransactionModel.create(transactionInput());
      expect(transaction.status).toBe("initiated");
      expect(transaction.providerStatus).toBeNull();
      expect(transaction.occurredAt).toBeInstanceOf(Date);
      expect(transaction.orderNumbers).toEqual(["NB-20261227-ABC123"]);

      const error = await validationErrorOf(
        new TransactionModel(
          transactionInput({ status: "paid", method: "wallet", amount: -1, transactionId: "TXN-BAD" }),
        ).validate(),
      );
      expect(Object.keys(error.errors)).toEqual(expect.arrayContaining(["status", "method", "amount"]));

      expect(await duplicateKeyOf(TransactionModel.create(transactionInput()))).toBe(11000);
    });
  });

  describe("Session and PasswordResetToken", () => {
    it("requires expiresAt and unique reset token hashes", async () => {
      const user = new Types.ObjectId();

      const session = await SessionModel.create({
        user,
        refreshTokenHash: "a".repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect(session.revokedAt).toBeNull();
      expect(session.replacedBy).toBeNull();

      const missingExpiry = await validationErrorOf(
        new SessionModel({ user, refreshTokenHash: "b".repeat(64) }).validate(),
      );
      expect(missingExpiry.errors.expiresAt).toBeDefined();

      await PasswordResetTokenModel.create({
        user,
        tokenHash: "c".repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect(
        await duplicateKeyOf(
          PasswordResetTokenModel.create({
            user,
            tokenHash: "c".repeat(64),
            expiresAt: new Date(Date.now() + 60_000),
          }),
        ),
      ).toBe(11000);
    });
  });
});
