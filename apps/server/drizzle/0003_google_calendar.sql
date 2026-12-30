CREATE TABLE `calendar_sources` (
	`calendar_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`is_primary` integer DEFAULT false NOT NULL,
	`selected` integer DEFAULT false NOT NULL,
	`sync_token` text
);
--> statement-breakpoint
CREATE TABLE `google_account` (
	`id` integer PRIMARY KEY NOT NULL,
	`refresh_token` text NOT NULL,
	`scope` text NOT NULL,
	`connected_at` text NOT NULL,
	`needs_reauth_at` text,
	`last_synced_at` text,
	CONSTRAINT "google_account_single_row" CHECK("google_account"."id" = 1)
);
