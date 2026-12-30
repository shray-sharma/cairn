ALTER TABLE `calendar_cache` ADD `busy_only` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `calendar_sources` ADD `access_role` text DEFAULT 'reader' NOT NULL;