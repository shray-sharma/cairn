CREATE TABLE `calendar_cache` (
	`google_event_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`title` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`all_day` integer NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`calendar_id`, `google_event_id`)
);
--> statement-breakpoint
CREATE INDEX `calendar_cache_start_idx` ON `calendar_cache` (`start`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'open' NOT NULL,
	`parent_id` text,
	`project_id` text,
	`scheduled_date` text,
	`due_date` text,
	`pick_date` text,
	`pick_order` integer,
	`starred` integer DEFAULT false NOT NULL,
	`rolled_count` integer DEFAULT 0 NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`capture_id` text,
	`created_at` text NOT NULL,
	`completed_at` text,
	FOREIGN KEY (`parent_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "tasks_status_check" CHECK("tasks"."status" IN ('open', 'done', 'dropped', 'someday')),
	CONSTRAINT "tasks_source_check" CHECK("tasks"."source" IN ('manual', 'capture', 'make_smaller'))
);
--> statement-breakpoint
CREATE INDEX `tasks_pick_date_idx` ON `tasks` (`pick_date`);--> statement-breakpoint
CREATE INDEX `tasks_scheduled_date_idx` ON `tasks` (`scheduled_date`);--> statement-breakpoint
CREATE INDEX `tasks_status_idx` ON `tasks` (`status`);--> statement-breakpoint
CREATE INDEX `tasks_parent_idx` ON `tasks` (`parent_id`);