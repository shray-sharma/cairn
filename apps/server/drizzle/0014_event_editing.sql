ALTER TABLE `calendar_cache` ADD `html_link` text;--> statement-breakpoint
ALTER TABLE `calendar_cache` ADD `editable` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `calendar_cache` ADD `recurring` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- The new columns fill on the next sync: start every calendar over with a full one (the cache is a copy of Google, not user data).
UPDATE `calendar_sources` SET `sync_token` = NULL;
