ALTER TABLE "analyses" ADD COLUMN "shareToken" TEXT;
CREATE UNIQUE INDEX "analyses_shareToken_key" ON "analyses"("shareToken");
ALTER TABLE "projects" ADD COLUMN "shareToken" TEXT;
CREATE UNIQUE INDEX "projects_shareToken_key" ON "projects"("shareToken");
