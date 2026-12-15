CREATE TABLE `fishpi_orders` (
	`activity_id` text PRIMARY KEY NOT NULL,
	`merchant_no` text NOT NULL,
	`order_no` text,
	`payer_oid` text NOT NULL,
	`amount` integer NOT NULL,
	`allocated` integer DEFAULT 0 NOT NULL,
	`refunded` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "fishpi_order_valid" CHECK("fishpi_orders"."amount">0 AND "fishpi_orders"."amount"%100=0
    AND "fishpi_orders"."allocated" BETWEEN 0 AND "fishpi_orders"."amount" AND "fishpi_orders"."allocated"%100=0
    AND "fishpi_orders"."refunded" BETWEEN 0 AND "fishpi_orders"."allocated" AND "fishpi_orders"."refunded"%100=0
    AND "fishpi_orders"."status" IN ('creating','pending','paid','funded','refunding','refunded','closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fishpi_orders_merchant_no_unique` ON `fishpi_orders` (`merchant_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `fishpi_orders_order_no_unique` ON `fishpi_orders` (`order_no`);--> statement-breakpoint
-- Protect the snapshot even if another tab already started editing or deleting.
CREATE TRIGGER fishpi_draft_lock BEFORE UPDATE ON activities
WHEN OLD.opened_at IS NULL AND NEW.opened_at IS NULL
  AND EXISTS(SELECT 1 FROM fishpi_orders WHERE activity_id=OLD.id AND status NOT IN ('refunded','closed'))
BEGIN
  SELECT RAISE(ABORT,'fishpi order locks this draft');
END;--> statement-breakpoint
CREATE TRIGGER fishpi_open_funded BEFORE UPDATE OF opened_at ON activities
WHEN OLD.points_system_id='cf1e7400-03fb-4a3b-95e3-a261cb777000'
  AND OLD.opened_at IS NULL AND NEW.opened_at IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM fishpi_orders WHERE activity_id=OLD.id AND status='funded' AND allocated=amount)
BEGIN
  SELECT RAISE(ABORT,'fishpi funding missing');
END;--> statement-breakpoint
-- Reserve in the same transaction as the claim. An ambiguous payout stays reserved.
CREATE TRIGGER fishpi_reserve BEFORE INSERT ON points_payments
WHEN NEW.system_id='cf1e7400-03fb-4a3b-95e3-a261cb777000'
  AND (NEW.amount_minor%100!=0 OR NEW.amount_minor<=0 OR NOT EXISTS(
    SELECT 1 FROM fishpi_orders o JOIN users u ON u.id=NEW.recipient_user_id
    WHERE o.activity_id=NEW.activity_id AND o.status='funded' AND u.provider='fishpi'
    AND o.allocated>=NEW.amount_minor+COALESCE((SELECT SUM(amount_minor) FROM points_payments
      WHERE activity_id=NEW.activity_id),0)))
BEGIN
  SELECT RAISE(ABORT,'fishpi pool unavailable');
END;