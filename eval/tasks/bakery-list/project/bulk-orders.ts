import type { NewOrder } from "./api/orders.ts";

// Bulk orders for offices, planned for spring. Nothing calls this yet.
export type BulkOrder = { company: string; orders: NewOrder[] };

export const bulkTotal = ({ orders }: BulkOrder): number => orders.reduce((sum, order) => sum + order.price, 0);
