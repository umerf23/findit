-- ============================================================
-- FindIt — Align Claims table with backend + admin dashboard
-- Run once on your SQL Server database (SSMS / Azure Data Studio)
-- ============================================================

-- 1) Claim_Statuses lookup
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Claim_Statuses')
BEGIN
    CREATE TABLE Claim_Statuses (
        cstatus_id   INT          PRIMARY KEY,
        status_name  VARCHAR(20)  NOT NULL UNIQUE
    );
    INSERT INTO Claim_Statuses (cstatus_id, status_name) VALUES
    (1, 'pending'), (2, 'approved'), (3, 'rejected');
END
GO

-- 2) Add cstatus_id if missing (migrate from claim_status varchar)
IF COL_LENGTH('Claims', 'cstatus_id') IS NULL
BEGIN
    ALTER TABLE Claims ADD cstatus_id INT NULL;
END
GO

IF COL_LENGTH('Claims', 'cstatus_id') IS NOT NULL
BEGIN
    UPDATE Claims SET cstatus_id = 1 WHERE cstatus_id IS NULL;

    IF COL_LENGTH('Claims', 'claim_status') IS NOT NULL
    BEGIN
        UPDATE Claims SET cstatus_id = 2 WHERE LOWER(claim_status) = 'approved' AND cstatus_id = 1;
        UPDATE Claims SET cstatus_id = 3 WHERE LOWER(claim_status) = 'rejected' AND cstatus_id IN (1, 2);
    END

    ALTER TABLE Claims ALTER COLUMN cstatus_id INT NOT NULL;
END
GO

-- 3) Allow single-item claims (lost OR found, not both required)
IF COL_LENGTH('Claims', 'lost_id') IS NOT NULL
    ALTER TABLE Claims ALTER COLUMN lost_id INT NULL;
GO
IF COL_LENGTH('Claims', 'found_id') IS NOT NULL
    ALTER TABLE Claims ALTER COLUMN found_id INT NULL;
GO

-- 4) FK to Claim_Statuses (skip if already exists)
IF NOT EXISTS (
    SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_Claims_Claim_Statuses'
)
BEGIN
    ALTER TABLE Claims ADD CONSTRAINT FK_Claims_Claim_Statuses
        FOREIGN KEY (cstatus_id) REFERENCES Claim_Statuses(cstatus_id);
END
GO

PRINT 'Claims migration finished. Restart the backend and test Claim Item on a product page.';
