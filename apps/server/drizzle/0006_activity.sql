CREATE TABLE `breaks` (
	`id` text PRIMARY KEY NOT NULL,
	`due_at` text NOT NULL,
	`delivered_at` text,
	`outcome` text,
	`deferred_for_game` integer DEFAULT false NOT NULL,
	`resolved_at` text,
	CONSTRAINT "breaks_outcome_check" CHECK("breaks"."outcome" IN ('done', 'snoozed', 'dismissed', 'ignored', 'auto_idle'))
);
--> statement-breakpoint
CREATE INDEX `breaks_due_at_idx` ON `breaks` (`due_at`);--> statement-breakpoint
CREATE TABLE `game_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`game_id` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`logical_date` text NOT NULL,
	`worth_it` text,
	FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "game_sessions_worth_it_check" CHECK("game_sessions"."worth_it" IN ('yes', 'meh', 'no'))
);
--> statement-breakpoint
CREATE INDEX `game_sessions_logical_date_idx` ON `game_sessions` (`logical_date`);--> statement-breakpoint
CREATE TABLE `games` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`process_names` text NOT NULL,
	`match_process` text,
	`watched` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `screen_time` (
	`logical_date` text NOT NULL,
	`category` text NOT NULL,
	`seconds` integer NOT NULL,
	PRIMARY KEY(`logical_date`, `category`),
	CONSTRAINT "screen_time_category_check" CHECK("screen_time"."category" IN ('games', 'youtube', 'reddit', 'other'))
);
