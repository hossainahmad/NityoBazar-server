import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

/** One persisted cart per customer; product prices are always resolved live. */
export interface CartItem {
  product: Types.ObjectId;
  quantity: number;
}

export interface Cart {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  items: CartItem[];
  createdAt: Date;
  updatedAt: Date;
}

export const MAX_CART_ITEM_QUANTITY = 99;

const cartItemSchema = new Schema<CartItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    quantity: {
      type: Number,
      required: true,
      min: [1, "Quantity must be at least 1."],
      max: [MAX_CART_ITEM_QUANTITY, `Quantity cannot exceed ${MAX_CART_ITEM_QUANTITY}.`],
      validate: { validator: Number.isInteger, message: "Quantity must be an integer." },
    },
  },
  { _id: false },
);

const cartSchema = new Schema<Cart>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    items: { type: [cartItemSchema], default: [] },
  },
  { timestamps: true, versionKey: false },
);

cartSchema.index({ user: 1 }, { unique: true, name: "user_unique" });
cartSchema.index({ "items.product": 1 }, { name: "items_product" });

export const CartModel = model<Cart>("Cart", cartSchema);
