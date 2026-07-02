-- ============================================================
-- Concurrency Control Migration for FindItDB
-- Adds ROWVERSION columns + unique constraint for Claims
-- Safe to run multiple times (IF NOT EXISTS guards)
-- ============================================================

-- 1. Add row_version columns (ROWVERSION auto-populates, changes on every UPDATE)
--    These do NOT break existing INSERT/SELECT queries.

-- Lost_Items
IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Lost_Items' AND COLUMN_NAME = 'row_version'
)
BEGIN
    ALTER TABLE Lost_Items ADD row_version ROWVERSION;
    PRINT 'Added row_version to Lost_Items';
END
GO

-- Found_Items
IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Found_Items' AND COLUMN_NAME = 'row_version'
)
BEGIN
    ALTER TABLE Found_Items ADD row_version ROWVERSION;
    PRINT 'Added row_version to Found_Items';
END
GO

-- Claims
IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Claims' AND COLUMN_NAME = 'row_version'
)
BEGIN
    ALTER TABLE Claims ADD row_version ROWVERSION;
    PRINT 'Added row_version to Claims';
END
GO

-- Matches
IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Matches' AND COLUMN_NAME = 'row_version'
)
BEGIN
    ALTER TABLE Matches ADD row_version ROWVERSION;
    PRINT 'Added row_version to Matches';
END
GO

-- Users
IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Users' AND COLUMN_NAME = 'row_version'
)
BEGIN
    ALTER TABLE Users ADD row_version ROWVERSION;
    PRINT 'Added row_version to Users';
END
GO

-- Reports_Abuse
IF NOT EXISTS (
    SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME = 'Reports_Abuse' AND COLUMN_NAME = 'row_version'
)
BEGIN
    ALTER TABLE Reports_Abuse ADD row_version ROWVERSION;
    PRINT 'Added row_version to Reports_Abuse';
END
GO

-- 2. Unique constraint on Claims to prevent duplicate claims (defense-in-depth)
--    A user should not be able to submit two pending claims for the same item.
--    Uses a filtered unique index since lost_id and found_id are nullable.

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'UQ_Claims_User_LostItem' AND object_id = OBJECT_ID('Claims')
)
BEGIN
    CREATE UNIQUE INDEX UQ_Claims_User_LostItem
    ON Claims (claimant_user_id, lost_id)
    WHERE lost_id IS NOT NULL AND cstatus_id = 1;
    PRINT 'Added unique index UQ_Claims_User_LostItem';
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'UQ_Claims_User_FoundItem' AND object_id = OBJECT_ID('Claims')
)
BEGIN
    CREATE UNIQUE INDEX UQ_Claims_User_FoundItem
    ON Claims (claimant_user_id, found_id)
    WHERE found_id IS NOT NULL AND cstatus_id = 1;
    PRINT 'Added unique index UQ_Claims_User_FoundItem';
END
GO

PRINT '✓ Concurrency migration complete';
GO
