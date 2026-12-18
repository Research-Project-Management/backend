CREATE TABLE "page_stars" (
    "page_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pk_page_stars" PRIMARY KEY ("page_id", "user_id"),
    CONSTRAINT "fk_page_stars_page_id" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "fk_page_stars_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_page_stars_user_space" ON "page_stars"("user_id", "space_id");
