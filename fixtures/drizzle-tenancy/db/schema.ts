import { pgTable, uuid, text, integer } from "drizzle-orm/pg-core";

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
});

export const invoices = pgTable("invoices", {
  id: uuid("id").primaryKey(),
  amount: integer("amount").notNull(),
  status: text("status").notNull(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
});

export const notes = pgTable("notes", {
  id: uuid("id").primaryKey(),
  body: text("body").notNull(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
});
