-- ============================================================
-- FindIt — Align Reports_Abuse with backend + admin dashboard
-- Run once on SQL Server if reports fail or admin list is empty
-- ============================================================

-- 1) Lookup tables
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Report_Entities')
BEGIN
    CREATE TABLE Report_Entities (
        entity_id   INT PRIMARY KEY,
        entity_name VARCHAR(50) NOT NULL UNIQUE
    );
    INSERT INTO Report_Entities (entity_id, entity_name) VALUES
    (1, 'lost_item'), (2, 'found_item'), (3, 'claim'), (4, 'user');
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Report_Reasons')
BEGIN
    CREATE TABLE Report_Reasons (
        reason_id   INT PRIMARY KEY,
        reason_name VARCHAR(50) NOT NULL UNIQUE
    );
    INSERT INTO Report_Reasons (reason_id, reason_name) VALUES
    (1, 'Fake'), (2, 'Spam'), (3, 'Inappropriate'), (4, 'Duplicate');
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Report_Statuses')
BEGIN
    CREATE TABLE Report_Statuses (
        rstatus_id  INT PRIMARY KEY,
        status_name VARCHAR(20) NOT NULL UNIQUE
    );
    INSERT INTO Report_Statuses (rstatus_id, status_name) VALUES
    (1, 'pending'), (2, 'reviewed'), (3, 'dismissed');
END
GO

-- 2) Add normalized columns if old Reports_Abuse exists
IF COL_LENGTH('Reports_Abuse', 'entity_id') IS NULL
    ALTER TABLE Reports_Abuse ADD entity_id INT NULL;
GO
IF COL_LENGTH('Reports_Abuse', 'reason_id') IS NULL
    ALTER TABLE Reports_Abuse ADD reason_id INT NULL;
GO
IF COL_LENGTH('Reports_Abuse', 'rstatus_id') IS NULL
    ALTER TABLE Reports_Abuse ADD rstatus_id INT NULL;
GO

-- 3) Migrate old varchar columns → IDs (when present)
IF COL_LENGTH('Reports_Abuse', 'reported_entity') IS NOT NULL
   AND COL_LENGTH('Reports_Abuse', 'entity_id') IS NOT NULL
BEGIN
    UPDATE ra SET entity_id = re.entity_id
    FROM Reports_Abuse ra
    INNER JOIN Report_Entities re ON re.entity_name = ra.reported_entity
    WHERE ra.entity_id IS NULL;
END
GO

IF COL_LENGTH('Reports_Abuse', 'reason') IS NOT NULL
   AND COL_LENGTH('Reports_Abuse', 'reason_id') IS NOT NULL
BEGIN
    UPDATE ra SET reason_id = rr.reason_id
    FROM Reports_Abuse ra
    INNER JOIN Report_Reasons rr ON LOWER(rr.reason_name) = LOWER(ra.reason)
    WHERE ra.reason_id IS NULL;

    UPDATE Reports_Abuse SET reason_id = 1 WHERE reason_id IS NULL AND LOWER(reason) = 'fake';
    UPDATE Reports_Abuse SET reason_id = 2 WHERE reason_id IS NULL AND LOWER(reason) = 'spam';
    UPDATE Reports_Abuse SET reason_id = 3 WHERE reason_id IS NULL AND LOWER(reason) IN ('inappropriate', 'harassment');
    UPDATE Reports_Abuse SET reason_id = 4 WHERE reason_id IS NULL AND LOWER(reason) = 'duplicate';
END
GO

IF COL_LENGTH('Reports_Abuse', 'status') IS NOT NULL
   AND COL_LENGTH('Reports_Abuse', 'rstatus_id') IS NOT NULL
BEGIN
    UPDATE ra SET rstatus_id = rs.rstatus_id
    FROM Reports_Abuse ra
    INNER JOIN Report_Statuses rs ON rs.status_name = ra.status
    WHERE ra.rstatus_id IS NULL;
END
GO

UPDATE Reports_Abuse SET entity_id = 1 WHERE entity_id IS NULL;
UPDATE Reports_Abuse SET reason_id = 1 WHERE reason_id IS NULL;
UPDATE Reports_Abuse SET rstatus_id = 1 WHERE rstatus_id IS NULL;
GO

IF COL_LENGTH('Reports_Abuse', 'entity_id') IS NOT NULL
    ALTER TABLE Reports_Abuse ALTER COLUMN entity_id INT NOT NULL;
IF COL_LENGTH('Reports_Abuse', 'reason_id') IS NOT NULL
    ALTER TABLE Reports_Abuse ALTER COLUMN reason_id INT NOT NULL;
IF COL_LENGTH('Reports_Abuse', 'rstatus_id') IS NOT NULL
    ALTER TABLE Reports_Abuse ALTER COLUMN rstatus_id INT NOT NULL;
GO

PRINT 'Reports migration finished. Test: Report Listing / Report User on a product page, then Admin → Reports.';
