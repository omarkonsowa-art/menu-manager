ALTER TABLE "approval_requests" ADD COLUMN "kind" text DEFAULT 'publish' NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD COLUMN "target_publication_id" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "restored_from" text;