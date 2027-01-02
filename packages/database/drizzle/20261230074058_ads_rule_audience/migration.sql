DO $$
BEGIN
  CREATE TYPE "adsConversionRuleAudience" AS ENUM('adAttributed', 'everyone');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN IF NOT EXISTS "audience" "adsConversionRuleAudience" DEFAULT 'adAttributed'::"adsConversionRuleAudience" NOT NULL;
