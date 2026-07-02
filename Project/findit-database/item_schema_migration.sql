/* ════════════════════════════════════════════════════════════════════
   item_schema_migration.sql
   --------------------------------------------------------------------
   Brings an existing FindItDB up to the NORMALIZED item schema that the
   application code (routes/Items.js, routes/admin.js, routes/user.js,
   routes/matches.js) expects:

     • Item_Statuses / Item_Types  lookup tables (+ seed)
     • status_id FK column on Lost_Items / Found_Items
       (backfilled from the legacy `status` VARCHAR, which is then dropped)
     • Item_Images, Lost_Item_Colors, Found_Item_Colors
     • Match_Types / Match_Statuses / Matches  (match suggestions feature)

   Status id mapping (authoritative — from code inserts + user.js comment):
     1=active(lost)  2=matched(both)  3=returned(both)
     4=closed(both)  5=unclaimed(found)

   Idempotent: every step is guarded, safe to re-run.
   Batches are separated by GO (the runner splits on lines containing only GO).
════════════════════════════════════════════════════════════════════ */
SET NOCOUNT ON;
GO

/* ── Item_Statuses ──────────────────────────────────────────────── */
IF OBJECT_ID('Item_Statuses','U') IS NULL
BEGIN
  CREATE TABLE Item_Statuses (
    status_id   INT PRIMARY KEY,
    status_name VARCHAR(50)  NOT NULL,
    applies_to  VARCHAR(20)  NOT NULL,
    description VARCHAR(255)
  );
  INSERT INTO Item_Statuses (status_id, status_name, applies_to, description) VALUES
    (1, 'active',    'lost',  'Lost item listing is live and active.'),
    (2, 'matched',   'both',  'Potential owner match found.'),
    (3, 'returned',  'both',  'Item successfully returned to its owner.'),
    (4, 'closed',    'both',  'Report closed or expired.'),
    (5, 'unclaimed', 'found', 'Found item reported but not yet claimed.');
END
GO

/* ── Item_Types (1=lost, 2=found — used as Item_Images.item_type_id) ── */
IF OBJECT_ID('Item_Types','U') IS NULL
BEGIN
  CREATE TABLE Item_Types (
    item_type_id INT PRIMARY KEY,
    type_name    VARCHAR(50) NOT NULL
  );
  INSERT INTO Item_Types (item_type_id, type_name) VALUES (1, 'lost'), (2, 'found');
END
GO

/* ── Lost_Items.status_id : add column ──────────────────────────── */
IF COL_LENGTH('Lost_Items','status_id') IS NULL
  ALTER TABLE Lost_Items ADD status_id INT NULL;
GO

/* ── Lost_Items.status_id : backfill from legacy `status` varchar ── */
IF COL_LENGTH('Lost_Items','status') IS NOT NULL
  UPDATE Lost_Items
  SET status_id = CASE LOWER(LTRIM(RTRIM(status)))
                    WHEN 'active'    THEN 1
                    WHEN 'matched'   THEN 2
                    WHEN 'returned'  THEN 3
                    WHEN 'closed'    THEN 4
                    WHEN 'unclaimed' THEN 5
                    ELSE 1
                  END
  WHERE status_id IS NULL;
-- Any rows still NULL (e.g. legacy column already gone) default to active.
UPDATE Lost_Items SET status_id = 1 WHERE status_id IS NULL;
GO

/* ── Found_Items.status_id : add column ─────────────────────────── */
IF COL_LENGTH('Found_Items','status_id') IS NULL
  ALTER TABLE Found_Items ADD status_id INT NULL;
GO

/* ── Found_Items.status_id : backfill (default unclaimed=5) ──────── */
IF COL_LENGTH('Found_Items','status') IS NOT NULL
  UPDATE Found_Items
  SET status_id = CASE LOWER(LTRIM(RTRIM(status)))
                    WHEN 'matched'   THEN 2
                    WHEN 'returned'  THEN 3
                    WHEN 'closed'    THEN 4
                    WHEN 'unclaimed' THEN 5
                    ELSE 5
                  END
  WHERE status_id IS NULL;
UPDATE Found_Items SET status_id = 5 WHERE status_id IS NULL;
GO

/* ── Enforce NOT NULL + FK on the new status_id columns ─────────── */
ALTER TABLE Lost_Items  ALTER COLUMN status_id INT NOT NULL;
ALTER TABLE Found_Items ALTER COLUMN status_id INT NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_Lost_Items_Item_Statuses')
  ALTER TABLE Lost_Items  ADD CONSTRAINT FK_Lost_Items_Item_Statuses
    FOREIGN KEY (status_id) REFERENCES Item_Statuses(status_id);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_Found_Items_Item_Statuses')
  ALTER TABLE Found_Items ADD CONSTRAINT FK_Found_Items_Item_Statuses
    FOREIGN KEY (status_id) REFERENCES Item_Statuses(status_id);
GO

/* ── Drop legacy `status` varchar (drop dependent default/check constraints first) ── */
DECLARE @dropLost NVARCHAR(MAX) = N'';
SELECT @dropLost = @dropLost + 'ALTER TABLE Lost_Items DROP CONSTRAINT ' + QUOTENAME(name) + ';'
FROM sys.objects
WHERE parent_object_id = OBJECT_ID('Lost_Items')
  AND object_id IN (
    SELECT dc.object_id FROM sys.default_constraints dc
      JOIN sys.columns c ON c.default_object_id = dc.object_id
      WHERE dc.parent_object_id = OBJECT_ID('Lost_Items') AND c.name = 'status'
    UNION
    SELECT cc.object_id FROM sys.check_constraints cc
      JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
      WHERE cc.parent_object_id = OBJECT_ID('Lost_Items') AND c.name = 'status'
  );
IF @dropLost <> N'' EXEC sp_executesql @dropLost;
IF COL_LENGTH('Lost_Items','status') IS NOT NULL
  ALTER TABLE Lost_Items DROP COLUMN status;
GO

DECLARE @dropFound NVARCHAR(MAX) = N'';
SELECT @dropFound = @dropFound + 'ALTER TABLE Found_Items DROP CONSTRAINT ' + QUOTENAME(name) + ';'
FROM sys.objects
WHERE parent_object_id = OBJECT_ID('Found_Items')
  AND object_id IN (
    SELECT dc.object_id FROM sys.default_constraints dc
      JOIN sys.columns c ON c.default_object_id = dc.object_id
      WHERE dc.parent_object_id = OBJECT_ID('Found_Items') AND c.name = 'status'
    UNION
    SELECT cc.object_id FROM sys.check_constraints cc
      JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
      WHERE cc.parent_object_id = OBJECT_ID('Found_Items') AND c.name = 'status'
  );
IF @dropFound <> N'' EXEC sp_executesql @dropFound;
IF COL_LENGTH('Found_Items','status') IS NOT NULL
  ALTER TABLE Found_Items DROP COLUMN status;
GO

/* ── Item_Images ────────────────────────────────────────────────── */
IF OBJECT_ID('Item_Images','U') IS NULL
  CREATE TABLE Item_Images (
    image_id     INT PRIMARY KEY IDENTITY(1,1),
    item_type_id INT          NOT NULL,
    item_id      INT          NOT NULL,
    image_url    VARCHAR(500) NOT NULL,
    is_primary   BIT          NOT NULL DEFAULT 0,
    uploaded_at  DATETIME     NOT NULL DEFAULT GETDATE(),
    CONSTRAINT FK_Item_Images_Item_Types
      FOREIGN KEY (item_type_id) REFERENCES Item_Types(item_type_id)
  );
GO

/* ── Lost_Item_Colors / Found_Item_Colors ──────────────────────── */
IF OBJECT_ID('Lost_Item_Colors','U') IS NULL
  CREATE TABLE Lost_Item_Colors (
    color_id INT PRIMARY KEY IDENTITY(1,1),
    lost_id  INT         NOT NULL,
    color    VARCHAR(50) NOT NULL,
    CONSTRAINT FK_Lost_Item_Colors_Lost_Items
      FOREIGN KEY (lost_id) REFERENCES Lost_Items(lost_id)
  );
GO

IF OBJECT_ID('Found_Item_Colors','U') IS NULL
  CREATE TABLE Found_Item_Colors (
    color_id INT PRIMARY KEY IDENTITY(1,1),
    found_id INT         NOT NULL,
    color    VARCHAR(50) NOT NULL,
    CONSTRAINT FK_Found_Item_Colors_Found_Items
      FOREIGN KEY (found_id) REFERENCES Found_Items(found_id)
  );
GO

/* ── Match_Types (1=auto, 2=manual) ─────────────────────────────── */
IF OBJECT_ID('Match_Types','U') IS NULL
BEGIN
  CREATE TABLE Match_Types (
    match_type_id INT PRIMARY KEY,
    type_name     VARCHAR(50)  NOT NULL,
    description   VARCHAR(255)
  );
  INSERT INTO Match_Types (match_type_id, type_name, description) VALUES
    (1, 'auto',   'Automatically suggested by the matching engine.'),
    (2, 'manual', 'Manually created by an administrator.');
END
GO

/* ── Match_Statuses (1=pending, 2=confirmed, 3=rejected) ────────── */
IF OBJECT_ID('Match_Statuses','U') IS NULL
BEGIN
  CREATE TABLE Match_Statuses (
    mstatus_id  INT PRIMARY KEY,
    status_name VARCHAR(20) NOT NULL UNIQUE,
    description VARCHAR(255)
  );
  INSERT INTO Match_Statuses (mstatus_id, status_name, description) VALUES
    (1, 'pending',   'Suggested match awaiting admin review.'),
    (2, 'confirmed', 'Match confirmed by an administrator.'),
    (3, 'rejected',  'Match rejected by an administrator.');
END
GO

/* ── Matches (columns aligned with admin.js ensureMatchSchema) ──── */
IF OBJECT_ID('Matches','U') IS NULL
  CREATE TABLE Matches (
    match_id         INT PRIMARY KEY IDENTITY(1,1),
    lost_id          INT           NOT NULL,
    found_id         INT           NOT NULL,
    similarity_score DECIMAL(5,2)  NULL,
    match_type_id    INT           NOT NULL DEFAULT 1,
    match_type       VARCHAR(10)   NULL,
    matched_by       INT           NULL,
    match_date       DATETIME      NOT NULL DEFAULT GETDATE(),
    mstatus_id       INT           NOT NULL DEFAULT 1,
    notes            NVARCHAR(MAX) NULL,
    CONSTRAINT FK_Matches_Lost_Items   FOREIGN KEY (lost_id)       REFERENCES Lost_Items(lost_id),
    CONSTRAINT FK_Matches_Found_Items  FOREIGN KEY (found_id)      REFERENCES Found_Items(found_id),
    CONSTRAINT FK_Matches_Match_Types  FOREIGN KEY (match_type_id) REFERENCES Match_Types(match_type_id),
    CONSTRAINT FK_Matches_Match_Status FOREIGN KEY (mstatus_id)    REFERENCES Match_Statuses(mstatus_id),
    CONSTRAINT FK_Matches_Users        FOREIGN KEY (matched_by)    REFERENCES Users(user_id)
  );
GO
