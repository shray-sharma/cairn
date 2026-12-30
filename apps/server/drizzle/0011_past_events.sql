CREATE TABLE `past_events` (
	`logical_date` text NOT NULL,
	`calendar_id` text NOT NULL,
	`google_event_id` text NOT NULL,
	`title` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`all_day` integer NOT NULL,
	`busy_only` integer NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`logical_date`, `calendar_id`, `google_event_id`)
);
