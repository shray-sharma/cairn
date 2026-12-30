CREATE TABLE `phone_screen_time` (
	`logical_date` text NOT NULL,
	`category` text NOT NULL,
	`seconds` integer NOT NULL,
	PRIMARY KEY(`logical_date`, `category`),
	CONSTRAINT "phone_screen_time_category_check" CHECK("phone_screen_time"."category" IN ('games', 'video', 'social', 'other'))
);
