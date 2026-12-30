CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`logical_date` text NOT NULL,
	`recorded_at` text NOT NULL,
	`text` text NOT NULL,
	`status` text NOT NULL,
	`edited` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT "journal_status_check" CHECK("journal_entries"."status" IN ('transcribing', 'done', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `journal_logical_date_idx` ON `journal_entries` (`logical_date`);