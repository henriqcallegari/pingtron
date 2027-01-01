-- PagerDuty Events API v2 routing key (per monitor, secret like webhooks).
ALTER TABLE monitors ADD COLUMN pagerduty_routing_key TEXT;
