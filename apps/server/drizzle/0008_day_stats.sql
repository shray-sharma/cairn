CREATE TABLE `day_stats` (
	`logical_date` text PRIMARY KEY NOT NULL,
	`events` integer NOT NULL,
	`event_minutes` integer NOT NULL,
	`updated_at` text NOT NULL
);
