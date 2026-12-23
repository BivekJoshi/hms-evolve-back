-- Invoices price a box or a strip, and stock is counted in single tablets. With whole paisa
-- for one, 500 tablets at 1.2345 were owed as 615.00 where the invoice says 617.25.
ALTER TABLE "purchase_lines" ALTER COLUMN "unit_cost" TYPE DECIMAL(14,4);

ALTER TABLE "delivery_lines" DROP CONSTRAINT "delivery_lines_valid";
ALTER TABLE "delivery_lines" ALTER COLUMN "unit_cost" TYPE DECIMAL(14,4);
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_valid" CHECK ("quantity" >= 0 AND "free_quantity" >= 0 AND "quantity" + "free_quantity" > 0 AND "unit_cost" >= 0 AND "amount" = ROUND("quantity" * "unit_cost", 2));
