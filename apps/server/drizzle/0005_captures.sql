CREATE TABLE `captures` (
	`id` text PRIMARY KEY NOT NULL,
	`raw_text` text,
	`context` text,
	`image_path` text,
	`proposal_json` text,
	`confirmed_json` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`device_id` text NOT NULL,
	`created_at` text NOT NULL,
	`resolved_at` text,
	CONSTRAINT "captures_status_check" CHECK("captures"."status" IN ('pending', 'confirmed', 'discarded'))
);
--> statement-breakpoint
CREATE INDEX `captures_created_at_idx` ON `captures` (`created_at`);--> statement-breakpoint
CREATE TABLE `created_events` (
	`id` text PRIMARY KEY NOT NULL,
	`capture_id` text,
	`google_event_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`capture_id`) REFERENCES `captures`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `notes` (
	`id` text PRIMARY KEY NOT NULL,
	`logical_date` text NOT NULL,
	`text` text NOT NULL,
	`source` text NOT NULL,
	`audio_id` text,
	`checkin_id` text,
	`capture_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`capture_id`) REFERENCES `captures`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "notes_source_check" CHECK("notes"."source" IN ('capture', 'checkin', 'voice'))
);
--> statement-breakpoint
CREATE INDEX `notes_logical_date_idx` ON `notes` (`logical_date`);