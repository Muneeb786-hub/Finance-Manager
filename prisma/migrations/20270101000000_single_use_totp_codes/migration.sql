-- Remembers accepted authenticator codes so each one works only once. Existing rows are untouched.
CREATE TABLE "UsedTwoFactorCode" (
    "userId" TEXT NOT NULL,
    "timeStep" INTEGER NOT NULL,
    "code" TEXT NOT NULL,

    CONSTRAINT "UsedTwoFactorCode_pkey" PRIMARY KEY ("userId", "timeStep", "code")
);

ALTER TABLE "UsedTwoFactorCode" ADD CONSTRAINT "UsedTwoFactorCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
