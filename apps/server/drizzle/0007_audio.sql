CREATE TABLE `audio` (
	`id` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`media_type` text NOT NULL,
	`duration_s` real NOT NULL,
	`transcript` text NOT NULL,
	`model` text NOT NULL,
	`kept` integer DEFAULT false NOT NULL,
	`delete_after` text,
	`checkin_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`checkin_id`) REFERENCES `checkins`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audio_delete_after_idx` ON `audio` (`delete_after`);