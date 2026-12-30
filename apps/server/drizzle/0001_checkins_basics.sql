CREATE TABLE `basics` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`window` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT "basics_window_check" CHECK("basics"."window" IN ('morning', 'afternoon', 'evening', 'any'))
);
--> statement-breakpoint
CREATE TABLE `basics_log` (
	`logical_date` text NOT NULL,
	`basic_id` text NOT NULL,
	`done_at` text NOT NULL,
	`source` text,
	PRIMARY KEY(`logical_date`, `basic_id`),
	FOREIGN KEY (`basic_id`) REFERENCES `basics`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `checkins` (
	`id` text PRIMARY KEY NOT NULL,
	`slot` text NOT NULL,
	`logical_date` text NOT NULL,
	`scheduled_at` text NOT NULL,
	`delivered_at` text,
	`delivered_to` text,
	`released_at` text,
	`responded_at` text,
	`answered_by` text,
	`answer_id` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`mood` integer,
	`energy` integer,
	`late_night` text,
	`tags` text,
	`game_id` text,
	`note` text,
	FOREIGN KEY (`delivered_to`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`answered_by`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "checkins_slot_check" CHECK("checkins"."slot" IN ('morning', 'afternoon', 'evening', 'late_night')),
	CONSTRAINT "checkins_status_check" CHECK("checkins"."status" IN ('pending', 'answered', 'expired', 'skipped')),
	CONSTRAINT "checkins_mood_check" CHECK("checkins"."mood" BETWEEN 1 AND 5),
	CONSTRAINT "checkins_energy_check" CHECK("checkins"."energy" BETWEEN 1 AND 5),
	CONSTRAINT "checkins_late_night_check" CHECK("checkins"."late_night" IN ('intentional', 'autopilot'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `checkins_slot_date_uq` ON `checkins` (`slot`,`logical_date`);--> statement-breakpoint
CREATE INDEX `checkins_status_scheduled_idx` ON `checkins` (`status`,`scheduled_at`);