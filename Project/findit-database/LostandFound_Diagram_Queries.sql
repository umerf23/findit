    -- ============================================================
    --  FindIt Lost & Found — Full Database Setup Script
    --  Run this on SQL Server Express (local)\SQLEXPRESS
    --  Database: FindItDB
    -- ============================================================

    -- Create & use the database
    IF NOT EXISTS (SELECT name FROM sys.databases WHERE name = 'FindItDB')
        CREATE DATABASE FindItDB;
    GO
    USE FindItDB;
    GO

    -- ============================================================
    --  STEP 1: DROP ALL TABLES (clean slate)
    -- ============================================================
    -- Drop in reverse FK order
    IF OBJECT_ID('Verification_Questions','U') IS NOT NULL DROP TABLE Verification_Questions;
    IF OBJECT_ID('Return_Records','U')         IS NOT NULL DROP TABLE Return_Records;
    IF OBJECT_ID('Reports_Abuse','U')          IS NOT NULL DROP TABLE Reports_Abuse;
    IF OBJECT_ID('Notifications','U')          IS NOT NULL DROP TABLE Notifications;
    IF OBJECT_ID('Matches','U')                IS NOT NULL DROP TABLE Matches;
    IF OBJECT_ID('Claims','U')                 IS NOT NULL DROP TABLE Claims;
    IF OBJECT_ID('Claim_Proof_Images','U')     IS NOT NULL DROP TABLE Claim_Proof_Images;
    IF OBJECT_ID('Claim_Statuses','U')         IS NOT NULL DROP TABLE Claim_Statuses;
    IF OBJECT_ID('Lost_Item_Tags','U')         IS NOT NULL DROP TABLE Lost_Item_Tags;
    IF OBJECT_ID('Found_Item_Tags','U')        IS NOT NULL DROP TABLE Found_Item_Tags;
    IF OBJECT_ID('Lost_Item_Colors','U')       IS NOT NULL DROP TABLE Lost_Item_Colors;
    IF OBJECT_ID('Found_Item_Colors','U')      IS NOT NULL DROP TABLE Found_Item_Colors;
    IF OBJECT_ID('Item_Images','U')            IS NOT NULL DROP TABLE Item_Images;
    IF OBJECT_ID('Lost_Items','U')             IS NOT NULL DROP TABLE Lost_Items;
    IF OBJECT_ID('Found_Items','U')            IS NOT NULL DROP TABLE Found_Items;
    IF OBJECT_ID('Item_Tags','U')              IS NOT NULL DROP TABLE Item_Tags;
    IF OBJECT_ID('Item_Statuses','U')          IS NOT NULL DROP TABLE Item_Statuses;
    IF OBJECT_ID('Item_Types','U')             IS NOT NULL DROP TABLE Item_Types;
    IF OBJECT_ID('Categories','U')             IS NOT NULL DROP TABLE Categories;
    IF OBJECT_ID('Locations','U')              IS NOT NULL DROP TABLE Locations;
    IF OBJECT_ID('Contact_Messages','U')       IS NOT NULL DROP TABLE Contact_Messages;
    IF OBJECT_ID('Admin_Permissions','U')      IS NOT NULL DROP TABLE Admin_Permissions;
    IF OBJECT_ID('Admin_Actions','U')          IS NOT NULL DROP TABLE Admin_Actions;
    IF OBJECT_ID('Admins','U')                 IS NOT NULL DROP TABLE Admins;
    IF OBJECT_ID('Users','U')                  IS NOT NULL DROP TABLE Users;
    IF OBJECT_ID('User_Phone_Numbers','U')     IS NOT NULL DROP TABLE User_Phone_Numbers;
    IF OBJECT_ID('Notif_Types','U')            IS NOT NULL DROP TABLE Notif_Types;
    IF OBJECT_ID('Match_Types','U')            IS NOT NULL DROP TABLE Match_Types;
    IF OBJECT_ID('Match_Statuses','U')         IS NOT NULL DROP TABLE Match_Statuses;
    IF OBJECT_ID('Report_Entities','U')        IS NOT NULL DROP TABLE Report_Entities;
    IF OBJECT_ID('Report_Reasons','U')         IS NOT NULL DROP TABLE Report_Reasons;
    IF OBJECT_ID('Report_Statuses','U')        IS NOT NULL DROP TABLE Report_Statuses;
    IF OBJECT_ID('Handover_Methods','U')       IS NOT NULL DROP TABLE Handover_Methods;
    IF OBJECT_ID('Logins','U')                 IS NOT NULL DROP TABLE Logins;
    IF OBJECT_ID('Roles','U')                  IS NOT NULL DROP TABLE Roles;
    GO

    -- ============================================================
    --  STEP 2: CREATE TABLES
    -- ============================================================

    -- Roles
    CREATE TABLE Roles (
        role_id    INT PRIMARY KEY IDENTITY(1,1),
        role_name  VARCHAR(50)  NOT NULL,
        can_signup BIT          NOT NULL DEFAULT 0,
        description VARCHAR(255)
    );

    -- Logins
    CREATE TABLE Logins (
        login_id   INT PRIMARY KEY IDENTITY(1,1),
        email      VARCHAR(255) NOT NULL UNIQUE,
        username   VARCHAR(255) NOT NULL,
        password   VARCHAR(255) NOT NULL,
        role_id    INT          NOT NULL,
        created_at DATETIME     NOT NULL DEFAULT GETDATE(),
        last_login DATETIME,
        FOREIGN KEY (role_id) REFERENCES Roles(role_id)
    );

    -- Users
    CREATE TABLE Users (
        user_id         INT PRIMARY KEY IDENTITY(1,1),
        login_id        INT          NOT NULL UNIQUE,
        first_name      VARCHAR(100) NOT NULL,
        last_name       VARCHAR(100) NOT NULL,
        city            VARCHAR(100),
        profile_picture VARCHAR(500),
        is_verified     BIT          NOT NULL DEFAULT 0,
        is_active       BIT          NOT NULL DEFAULT 1,
        created_at      DATETIME     NOT NULL DEFAULT GETDATE(),
        FOREIGN KEY (login_id) REFERENCES Logins(login_id)
    );

    -- User Phone Numbers
    CREATE TABLE User_Phone_Numbers (
        phone_id     INT PRIMARY KEY IDENTITY(1,1),
        user_id      INT          NOT NULL,
        phone_number VARCHAR(20)  NOT NULL,
        is_primary   BIT          NOT NULL DEFAULT 0,
        phone_type   VARCHAR(20),
        FOREIGN KEY (user_id) REFERENCES Users(user_id)
    );

    -- Admins
    CREATE TABLE Admins (
        admin_id      INT PRIMARY KEY IDENTITY(1,1),
        login_id      INT          NOT NULL UNIQUE,
        first_name    VARCHAR(100) NOT NULL,
        last_name     VARCHAR(100) NOT NULL,
        level_id      INT          NULL,
        department    VARCHAR(100),
        assigned_date DATE,
        assigned_by   INT,
        is_active     BIT          NOT NULL DEFAULT 1,
        FOREIGN KEY (login_id)    REFERENCES Logins(login_id),
        FOREIGN KEY (assigned_by) REFERENCES Admins(admin_id)
    );

    -- Notif_Types
    CREATE TABLE Notif_Types (
        ntype_id    INT PRIMARY KEY IDENTITY(1,1),
        type_name   VARCHAR(50)  NOT NULL,
        description VARCHAR(255)
    );

    -- Categories
    CREATE TABLE Categories (
        category_id   INT PRIMARY KEY IDENTITY(1,1),
        category_name VARCHAR(100) NOT NULL,
        description   VARCHAR(255),
        icon_url      VARCHAR(500),
        created_at    DATETIME     NOT NULL DEFAULT GETDATE()
    );

    -- Item_Types
    CREATE TABLE Item_Types (
        item_type_id INT PRIMARY KEY IDENTITY(1,1),
        type_name    VARCHAR(50) NOT NULL
    );

    -- Item_Statuses (no UNIQUE on status_name — same name can apply to both lost and found)
    CREATE TABLE Item_Statuses (
        status_id   INT PRIMARY KEY IDENTITY(1,1),
        status_name VARCHAR(50)  NOT NULL,
        applies_to  VARCHAR(20)  NOT NULL,
        description VARCHAR(255)
    );

    -- Item_Tags
    CREATE TABLE Item_Tags (
        tag_id     INT PRIMARY KEY IDENTITY(1,1),
        tag_name   VARCHAR(100) NOT NULL,
        created_at DATETIME     NOT NULL DEFAULT GETDATE()
    );

    -- Locations
    CREATE TABLE Locations (
        location_id  INT PRIMARY KEY IDENTITY(1,1),
        area         VARCHAR(200),
        city         VARCHAR(100)
    );

    -- Lost_Items
    CREATE TABLE Lost_Items (
        lost_id       INT PRIMARY KEY IDENTITY(1,1),
        user_id       INT          NOT NULL,
        category_id   INT          NOT NULL,
        location_id   INT,
        status_id     INT          NOT NULL,
        item_name     VARCHAR(200) NOT NULL,
        brand         VARCHAR(100),
        size          VARCHAR(50),
        serial_number VARCHAR(100),
        lost_date     DATE         NOT NULL,
        lost_time     TIME,
        description   TEXT,
        reward_offered VARCHAR(100),
        created_at    DATETIME     NOT NULL DEFAULT GETDATE(),
        updated_at    DATETIME     NOT NULL DEFAULT GETDATE(),
        FOREIGN KEY (user_id)     REFERENCES Users(user_id),
        FOREIGN KEY (category_id) REFERENCES Categories(category_id),
        FOREIGN KEY (location_id) REFERENCES Locations(location_id),
        FOREIGN KEY (status_id)   REFERENCES Item_Statuses(status_id)
    );

    -- Found_Items
    CREATE TABLE Found_Items (
        found_id              INT PRIMARY KEY IDENTITY(1,1),
        user_id               INT          NOT NULL,
        category_id           INT          NOT NULL,
        location_id           INT,
        status_id             INT          NOT NULL,
        item_name             VARCHAR(200) NOT NULL,
        brand                 VARCHAR(100),
        size                  VARCHAR(50),
        serial_number         VARCHAR(100),
        found_date            DATE         NOT NULL,
        found_time            TIME,
        current_storage_location VARCHAR(300),
        description           TEXT,
        is_verified           BIT          NOT NULL DEFAULT 0,
        created_at            DATETIME     NOT NULL DEFAULT GETDATE(),
        updated_at            DATETIME     NOT NULL DEFAULT GETDATE(),
        FOREIGN KEY (user_id)     REFERENCES Users(user_id),
        FOREIGN KEY (category_id) REFERENCES Categories(category_id),
        FOREIGN KEY (location_id) REFERENCES Locations(location_id),
        FOREIGN KEY (status_id)   REFERENCES Item_Statuses(status_id)
    );

    -- Lost_Item_Colors
    CREATE TABLE Lost_Item_Colors (
        color_id INT PRIMARY KEY IDENTITY(1,1),
        lost_id  INT          NOT NULL,
        color    VARCHAR(50)  NOT NULL,
        FOREIGN KEY (lost_id) REFERENCES Lost_Items(lost_id)
    );

    -- Found_Item_Colors
    CREATE TABLE Found_Item_Colors (
        color_id INT PRIMARY KEY IDENTITY(1,1),
        found_id INT          NOT NULL,
        color    VARCHAR(50)  NOT NULL,
        FOREIGN KEY (found_id) REFERENCES Found_Items(found_id)
    );

    -- Lost_Item_Tags
    CREATE TABLE Lost_Item_Tags (
        lost_id INT NOT NULL,
        tag_id  INT NOT NULL,
        PRIMARY KEY (lost_id, tag_id),
        FOREIGN KEY (lost_id) REFERENCES Lost_Items(lost_id),
        FOREIGN KEY (tag_id)  REFERENCES Item_Tags(tag_id)
    );

    -- Found_Item_Tags
    CREATE TABLE Found_Item_Tags (
        found_id INT NOT NULL,
        tag_id   INT NOT NULL,
        PRIMARY KEY (found_id, tag_id),
        FOREIGN KEY (found_id) REFERENCES Found_Items(found_id),
        FOREIGN KEY (tag_id)   REFERENCES Item_Tags(tag_id)
    );

    -- Item_Images
    CREATE TABLE Item_Images (
        image_id     INT PRIMARY KEY IDENTITY(1,1),
        item_type_id INT          NOT NULL,
        item_id      INT          NOT NULL,
        image_url    VARCHAR(500) NOT NULL,
        is_primary   BIT          NOT NULL DEFAULT 0,
        uploaded_at  DATETIME     NOT NULL DEFAULT GETDATE(),
        FOREIGN KEY (item_type_id) REFERENCES Item_Types(item_type_id)
    );

    -- Match_Types
    CREATE TABLE Match_Types (
        match_type_id INT PRIMARY KEY IDENTITY(1,1),
        type_name     VARCHAR(50)  NOT NULL,
        description   VARCHAR(255)
    );

    -- Match_Statuses
    CREATE TABLE Match_Statuses (
        mstatus_id  INT PRIMARY KEY IDENTITY(1,1),
        status_name VARCHAR(50)  NOT NULL,
        description VARCHAR(255)
    );

    -- Matches
    CREATE TABLE Matches (
        match_id         INT PRIMARY KEY IDENTITY(1,1),
        lost_id          INT             NOT NULL,
        found_id         INT             NOT NULL,
        similarity_score DECIMAL(5,2),
        match_type_id    INT             NOT NULL,
        matched_by       INT,
        match_date       DATETIME        NOT NULL DEFAULT GETDATE(),
        mstatus_id       INT             NOT NULL,
        notes            TEXT,
        FOREIGN KEY (lost_id)      REFERENCES Lost_Items(lost_id),
        FOREIGN KEY (found_id)     REFERENCES Found_Items(found_id),
        FOREIGN KEY (match_type_id) REFERENCES Match_Types(match_type_id),
        FOREIGN KEY (mstatus_id)   REFERENCES Match_Statuses(mstatus_id),
        FOREIGN KEY (matched_by)   REFERENCES Users(user_id)
    );

    -- Claim_Statuses
    CREATE TABLE Claim_Statuses (
        cstatus_id  INT PRIMARY KEY,
        status_name VARCHAR(20) NOT NULL UNIQUE,
        description VARCHAR(255)
    );

    -- Claims
    CREATE TABLE Claims (
        claim_id          INT PRIMARY KEY IDENTITY(1,1),
        lost_id           INT,
        found_id          INT,
        claimant_user_id  INT      NOT NULL,
        claim_date        DATETIME NOT NULL DEFAULT GETDATE(),
        proof_description TEXT,
        cstatus_id        INT      NOT NULL DEFAULT 1,
        reviewed_by       INT,
        review_date       DATETIME,
        rejection_reason  TEXT,
        FOREIGN KEY (lost_id)         REFERENCES Lost_Items(lost_id),
        FOREIGN KEY (found_id)        REFERENCES Found_Items(found_id),
        FOREIGN KEY (claimant_user_id) REFERENCES Users(user_id),
        FOREIGN KEY (cstatus_id)      REFERENCES Claim_Statuses(cstatus_id),
        FOREIGN KEY (reviewed_by)     REFERENCES Admins(admin_id)
    );

    -- Claim_Proof_Images
    CREATE TABLE Claim_Proof_Images (
        proof_image_id INT PRIMARY KEY IDENTITY(1,1),
        claim_id       INT          NOT NULL,
        image_url      VARCHAR(500) NOT NULL,
        uploaded_at    DATETIME     NOT NULL DEFAULT GETDATE(),
        FOREIGN KEY (claim_id) REFERENCES Claims(claim_id)
    );

    -- Verification_Questions
    CREATE TABLE Verification_Questions (
        question_id    INT PRIMARY KEY IDENTITY(1,1),
        claim_id       INT      NOT NULL,
        asked_by       INT      NOT NULL,
        question_text  TEXT     NOT NULL,
        answer_text    TEXT,
        is_satisfactory BIT,
        asked_at       DATETIME NOT NULL DEFAULT GETDATE(),
        answered_at    DATETIME,
        FOREIGN KEY (claim_id) REFERENCES Claims(claim_id),
        FOREIGN KEY (asked_by) REFERENCES Admins(admin_id)
    );

    -- Notifications
    CREATE TABLE Notifications (
        notification_id INT PRIMARY KEY IDENTITY(1,1),
        user_id         INT      NOT NULL,
        message         TEXT     NOT NULL,
        ntype_id        INT      NOT NULL,
        is_read         BIT      NOT NULL DEFAULT 0,
        created_at      DATETIME NOT NULL DEFAULT GETDATE(),
        related_entity  VARCHAR(50),
        related_id      INT,
        FOREIGN KEY (user_id)  REFERENCES Users(user_id),
        FOREIGN KEY (ntype_id) REFERENCES Notif_Types(ntype_id)
    );

    -- Contact_Messages
    CREATE TABLE Contact_Messages (
        message_id   INT PRIMARY KEY IDENTITY(1,1),
        sender_name  VARCHAR(100)  NOT NULL,
        sender_email VARCHAR(255)  NOT NULL,
        subject      VARCHAR(200)  NOT NULL DEFAULT 'General inquiry',
        message      NVARCHAR(MAX) NOT NULL,
        is_read      BIT           NOT NULL DEFAULT 0,
        created_at   DATETIME      NOT NULL DEFAULT GETDATE(),
        user_id      INT,
        FOREIGN KEY (user_id) REFERENCES Users(user_id)
    );

    -- Report_Entities
    CREATE TABLE Report_Entities (
        entity_id   INT PRIMARY KEY IDENTITY(1,1),
        entity_name VARCHAR(50)  NOT NULL,
        description VARCHAR(255)
    );

    -- Report_Reasons
    CREATE TABLE Report_Reasons (
        reason_id   INT PRIMARY KEY IDENTITY(1,1),
        reason_name VARCHAR(100) NOT NULL,
        severity    VARCHAR(20)  NOT NULL,
        description VARCHAR(255)
    );

    -- Report_Statuses
    CREATE TABLE Report_Statuses (
        rstatus_id  INT PRIMARY KEY IDENTITY(1,1),
        status_name VARCHAR(50)  NOT NULL,
        description VARCHAR(255)
    );

    -- Reports_Abuse
    CREATE TABLE Reports_Abuse (
        report_id          INT PRIMARY KEY IDENTITY(1,1),
        reported_by        INT      NOT NULL,
        entity_id          INT      NOT NULL,
        reported_entity_id INT      NOT NULL,
        reason_id          INT      NOT NULL,
        description        TEXT,
        report_date        DATETIME NOT NULL DEFAULT GETDATE(),
        rstatus_id         INT      NOT NULL,
        reviewed_by        INT,
        action_taken       VARCHAR(255),
        FOREIGN KEY (reported_by) REFERENCES Users(user_id),
        FOREIGN KEY (entity_id)   REFERENCES Report_Entities(entity_id),
        FOREIGN KEY (reason_id)   REFERENCES Report_Reasons(reason_id),
        FOREIGN KEY (rstatus_id)  REFERENCES Report_Statuses(rstatus_id),
        FOREIGN KEY (reviewed_by) REFERENCES Admins(admin_id)
    );

    -- Handover_Methods
    CREATE TABLE Handover_Methods (
        method_id   INT PRIMARY KEY IDENTITY(1,1),
        method_name VARCHAR(100) NOT NULL,
        description VARCHAR(255)
    );

    -- Return_Records
    CREATE TABLE Return_Records (
        return_id            INT PRIMARY KEY IDENTITY(1,1),
        claim_id             INT      NOT NULL,
        returned_by          INT      NOT NULL,
        returned_to          INT      NOT NULL,
        return_date          DATE     NOT NULL,
        return_time          TIME,
        return_location_id   INT,
        method_id            INT,
        confirmation_code    VARCHAR(100),
        is_confirmed         BIT      NOT NULL DEFAULT 0,
        owner_feedback       TEXT,
        return_proof_image   VARCHAR(500),
        FOREIGN KEY (claim_id)           REFERENCES Claims(claim_id),
        FOREIGN KEY (returned_by)        REFERENCES Admins(admin_id),
        FOREIGN KEY (returned_to)        REFERENCES Users(user_id),
        FOREIGN KEY (return_location_id) REFERENCES Locations(location_id),
        FOREIGN KEY (method_id)          REFERENCES Handover_Methods(method_id)
    );

    GO

    -- ============================================================
    --  STEP 3: INSERT SEED / LOOKUP DATA
    -- ============================================================

    -- Roles
    SET IDENTITY_INSERT Roles ON;
    INSERT INTO Roles (role_id, role_name, can_signup, description) VALUES
    (1, 'user',  1, 'Default role granted to public users upon self-registration.'),
    (2, 'admin', 0, 'Elevated role for platform staff. Self-registration not allowed.');
    SET IDENTITY_INSERT Roles OFF;

    -- Item_Statuses
    SET IDENTITY_INSERT Item_Statuses ON;
    INSERT INTO Item_Statuses (status_id, status_name, applies_to, description) VALUES
    (1, 'active',    'lost',  'Lost item listing is live and active.'),
    (2, 'unclaimed', 'found', 'Found item reported but not yet claimed.'),
    (3, 'matched',   'lost',  'Potential owner match found.'),
    (4, 'returned',  'lost',  'Item successfully returned to its owner.'),
    (5, 'closed',    'lost',  'Report closed or expired.'),
    (8, 'matched',   'found', 'Found item has been matched with a lost report.'),
    (9, 'returned',  'found', 'Found item has been returned to its owner.');
    SET IDENTITY_INSERT Item_Statuses OFF;

    -- Reset identity seed so next auto-insert starts after 9
    DBCC CHECKIDENT ('Item_Statuses', RESEED, 9);

    -- Claim_Statuses (non-identity PK)
    INSERT INTO Claim_Statuses (cstatus_id, status_name, description) VALUES
    (1, 'pending',  'Claim submitted by user, awaiting verification.'),
    (2, 'approved', 'Claim approved by finder or admin. Ready for handover.'),
    (3, 'rejected', 'Claim rejected due to incorrect verification details.'),
    (4, 'resolved', 'Handover complete and item successfully returned.');

    -- Match_Statuses
    SET IDENTITY_INSERT Match_Statuses ON;
    INSERT INTO Match_Statuses (mstatus_id, status_name, description) VALUES
    (1, 'pending',   'System detected a potential match. Awaiting user confirmation.'),
    (2, 'verified',  'Match confirmed by users or administrators.'),
    (3, 'rejected',  'Match reviewed and flagged as incorrect.'),
    (4, 'completed', 'Item successfully handed over and closed.');
    SET IDENTITY_INSERT Match_Statuses OFF;

    -- Match_Types
    SET IDENTITY_INSERT Match_Types ON;
    INSERT INTO Match_Types (match_type_id, type_name, description) VALUES
    (1, 'system_auto',   NULL),
    (2, 'admin_manual',  NULL);
    SET IDENTITY_INSERT Match_Types OFF;

    -- Notif_Types
    SET IDENTITY_INSERT Notif_Types ON;
    INSERT INTO Notif_Types (ntype_id, type_name, description) VALUES
    (1, 'general',  'Standard system notification or text alert.'),
    (2, 'match',    'Alert notifying users that a potential match has been found.'),
    (3, 'handover', 'Critical alert indicating an item claim or handover event.');
    SET IDENTITY_INSERT Notif_Types OFF;

    -- Item_Types
    SET IDENTITY_INSERT Item_Types ON;
    INSERT INTO Item_Types (item_type_id, type_name) VALUES
    (1, 'lost'),
    (2, 'found');
    SET IDENTITY_INSERT Item_Types OFF;

    -- Categories
    SET IDENTITY_INSERT Categories ON;
    INSERT INTO Categories (category_id, category_name) VALUES
    (1,  'Electronics'),
    (2,  'Bags & Backpacks'),
    (3,  'Wallets & Cards'),
    (4,  'Keys'),
    (5,  'Clothing & Accessories'),
    (6,  'Jewellery & Watches'),
    (7,  'Books & Stationery'),
    (8,  'ID & Documents'),
    (9,  'Sports Equipment'),
    (10, 'Other');
    SET IDENTITY_INSERT Categories OFF;

    -- Report_Entities
    SET IDENTITY_INSERT Report_Entities ON;
    INSERT INTO Report_Entities (entity_id, entity_name, description) VALUES
    (1, 'lost_item',  'Report is filed against a specific lost item listing.'),
    (2, 'found_item', 'Report is filed against a specific found item listing.'),
    (3, 'claim',      'Report or claim modification filed against a dispute.'),
    (4, 'user',       NULL);
    SET IDENTITY_INSERT Report_Entities OFF;

    -- Report_Reasons
    SET IDENTITY_INSERT Report_Reasons ON;
    INSERT INTO Report_Reasons (reason_id, reason_name, severity, description) VALUES
    (1, 'Fake / Fraudulent',   'high',   'Fraudulent listings, scam rewards, or intentional deception.'),
    (2, 'Spam',                'medium', 'Repetitive listings, commercial ads, or junk content.'),
    (3, 'Inappropriate Content','high',  'Harassment, abusive language, or inappropriate material.'),
    (4, 'Duplicate Listing',   'low',    'The exact same item posted multiple times by the same user.');
    SET IDENTITY_INSERT Report_Reasons OFF;

    -- Report_Statuses
    SET IDENTITY_INSERT Report_Statuses ON;
    INSERT INTO Report_Statuses (rstatus_id, status_name, description) VALUES
    (1, 'pending',      'Report has been submitted and is awaiting admin review.'),
    (2, 'under_review', 'An admin is currently investigating the reported item or user.'),
    (3, 'resolved',     'Action has been taken and the ticket is closed.'),
    (4, 'dismissed',    'Report was reviewed and rejected as a false alarm.');
    SET IDENTITY_INSERT Report_Statuses OFF;

    GO

    -- ============================================================
    --  STEP 4: CREATE ADMIN ACCOUNT
    --  Password: Admin@123  (bcrypt hash — works with the backend)
    -- ============================================================
    DECLARE @adminHash VARCHAR(255) = '$2b$10$FJVaXYYnh9kBugxBzzwIegHgIMs.nzC3aw87o3BfkzA4nFvC8g6pS';
    DECLARE @roleId INT = 2;
    DECLARE @loginId INT;

    -- Insert login
    INSERT INTO Logins (email, username, password, role_id)
    VALUES ('admin@findit.com', 'admin@findit.com', @adminHash, @roleId);

    SET @loginId = SCOPE_IDENTITY();

    -- Insert into Admins
    INSERT INTO Admins (login_id, first_name, last_name, is_active)
    VALUES (@loginId, 'Admin', 'FindIt', 1);

    -- Insert into Users (required for notifications to work)
    INSERT INTO Users (login_id, first_name, last_name, is_active)
    VALUES (@loginId, 'Admin', 'FindIt', 1);

    GO

    PRINT '============================================================';
    PRINT ' FindItDB setup complete!';
    PRINT ' Admin login: admin@findit.com  /  Password: Admin@123';
    PRINT '============================================================';