-- Existing checkout and sandbox orders deliberately keep NULL.
ALTER TABLE `fishpi_orders` ADD `mine_scope` text;--> statement-breakpoint
CREATE TRIGGER fishpi_scope_fixed BEFORE UPDATE OF mine_scope ON fishpi_orders
WHEN NEW.mine_scope IS NOT OLD.mine_scope
BEGIN
  SELECT RAISE(ABORT,'fishpi order scope is immutable');
END;--> statement-breakpoint
CREATE TRIGGER fishpi_mine_open BEFORE UPDATE OF opened_at ON activities
WHEN OLD.opened_at IS NULL AND NEW.opened_at IS NOT NULL AND EXISTS (
  SELECT 1 FROM fishpi_orders o WHERE o.activity_id=OLD.id AND o.app_id IS NOT NULL
    AND (o.refund_notified_at IS NOT NULL OR o.mine_scope IS NULL OR o.mine_scope NOT IN ('self','group')
      OR o.payee_minor IS NOT 0 OR OLD.participation_mode!='code'))
BEGIN
  SELECT RAISE(ABORT,'fishpi mine frozen');
END;--> statement-breakpoint
-- Keep 0062's claim, recipient and amount checks. Only an explicitly
-- self-funded private mine can pay its own author.
DROP TRIGGER points_payments_insert_consistency;--> statement-breakpoint
CREATE TRIGGER points_payments_insert_consistency
BEFORE INSERT ON points_payments
WHEN NOT EXISTS (
  SELECT 1 FROM claims c
  JOIN activities a ON a.id=c.activity_id
  JOIN reward_inventory r ON r.id=c.inventory_id AND r.activity_id=c.activity_id
  JOIN users u ON u.id=c.user_id
  WHERE c.id=NEW.claim_id AND a.id=NEW.activity_id AND a.funding='points'
    AND a.points_system_id=NEW.system_id AND a.author_id=NEW.author_id
    AND c.user_id=NEW.recipient_user_id
    AND (c.user_id!=a.author_id OR (a.points_system_id='cf1e7400-03fb-4a3b-95e3-a261cb777000'
      AND EXISTS(SELECT 1 FROM fishpi_orders o WHERE o.activity_id=a.id
        AND o.app_id IS NOT NULL AND o.mine_scope='self' AND o.payer_oid=u.external_id)))
    AND u.external_id=NEW.recipient_external_id
    AND r.amount_minor=NEW.amount_minor)
BEGIN
  SELECT RAISE(ABORT, 'points payment does not match its claim');
END;--> statement-breakpoint
-- The existing fishpi_reserve trigger accounts for all payments, including
-- uncertain ones. Freeze reservations as soon as a refund signal arrives.
CREATE TRIGGER fishpi_mine_reserve BEFORE INSERT ON points_payments
WHEN EXISTS (SELECT 1 FROM fishpi_orders o JOIN activities a ON a.id=o.activity_id
  WHERE o.activity_id=NEW.activity_id AND o.app_id IS NOT NULL
    AND (o.refund_notified_at IS NOT NULL OR o.refunded!=0 OR o.payee_minor IS NOT 0
      OR o.allocated!=o.amount OR a.participation_mode!='code' OR o.mine_scope IS NULL
      OR o.mine_scope NOT IN ('self','group')
      OR (o.mine_scope='self')!=(NEW.recipient_user_id=a.author_id)))
BEGIN
  SELECT RAISE(ABORT,'fishpi mine unavailable');
END;--> statement-breakpoint
CREATE UNIQUE INDEX fishpi_issue_receipt ON points_payments(trade_no)
 WHERE system_id='cf1e7400-03fb-4a3b-95e3-a261cb777000' AND trade_no IS NOT NULL;
