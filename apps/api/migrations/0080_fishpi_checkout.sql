ALTER TABLE `fishpi_orders` ADD `app_id` text;--> statement-breakpoint
ALTER TABLE `fishpi_orders` ADD `payment_url` text;--> statement-breakpoint
ALTER TABLE `fishpi_orders` ADD `expires_at` integer;--> statement-breakpoint
ALTER TABLE `fishpi_orders` ADD `payee_minor` integer;--> statement-breakpoint
ALTER TABLE `fishpi_orders` ADD `refund_notified_at` integer;