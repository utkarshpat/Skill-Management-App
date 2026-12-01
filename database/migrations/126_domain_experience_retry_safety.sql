-- Preserve migration 125 for workspaces where it is already recorded.
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.DomainExperienceCanReview'));
IF @definition IS NULL THROW 51000,'Install Domain Experience migration 125 before applying 126.',1;
IF CHARINDEX(N' IF @actor=@person OR @actor<>@reviewer OR dbo.AccessCan(@account,@actor,''profile.view'',1)<>1 OR dbo.AccessCan(@account,@actor,''skill.verify'',0)<>1',@definition)=0 THROW 51000,'Domain Experience procedure differs from migration 125.',1;
SET @definition=REPLACE(@definition,N' IF @actor=@person OR @actor<>@reviewer OR dbo.AccessCan(@account,@actor,''profile.view'',1)<>1 OR dbo.AccessCan(@account,@actor,''skill.verify'',0)<>1',N' IF @actor IS NULL OR @person IS NULL OR @reviewer IS NULL OR @actor=@person OR @actor<>@reviewer
  OR dbo.AccessCan(@account,@actor,''profile.view'',1)<>1 OR dbo.AccessCan(@account,@actor,''skill.verify'',0)<>1');
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'FUNCTION',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.DomainExperienceWorkspace'));
IF @definition IS NULL THROW 51000,'Install Domain Experience migration 125 before applying 126.',1;
IF CHARINDEX(N'   @summary nvarchar(4000)=JSON_VALUE(@payload,''$.summary''),@manager uniqueidentifier;',@definition)=0 THROW 51000,'Domain Experience procedure differs from migration 125.',1;
SET @definition=REPLACE(@definition,N'   @summary nvarchar(4000)=JSON_VALUE(@payload,''$.summary''),@manager uniqueidentifier;',N'   @summary nvarchar(4000)=JSON_VALUE(@payload,''$.summary''),@manager uniqueidentifier,
   @intent uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,''$.intentId''));
  IF (@id IS NULL AND @intent IS NULL) OR (@id IS NOT NULL AND @expected IS NULL)
   THROW 51000,''Choose a valid submission identifier or revision.'',1;');
IF CHARINDEX(N'   THROW 51000,''Choose terms from the current catalogue.'',1;',@definition)=0 THROW 51000,'Domain Experience procedure differs from migration 125.',1;
SET @definition=REPLACE(@definition,N'   THROW 51000,''Choose terms from the current catalogue.'',1;',N'   THROW 51000,''Choose terms from the current catalogue.'',1;
  IF @id IS NULL AND EXISTS(SELECT 1 FROM dbo.DomainExperience WHERE account_id=@account_id AND id=@intent) BEGIN
   IF NOT EXISTS(SELECT 1 FROM dbo.DomainExperience WHERE account_id=@account_id AND id=@intent AND person_id=@actor_id
    AND domain_id=@domain AND (industry_id=@industry OR industry_id IS NULL AND @industry IS NULL)
    AND start_on=@start AND (end_on=@end OR end_on IS NULL AND @end IS NULL) AND rank=@rank
    AND summary COLLATE Latin1_General_100_BIN2=@summary COLLATE Latin1_General_100_BIN2)
    THROW 51009,''Submission identifier is already in use. Refresh your profile before trying again.'',1;
   SELECT (SELECT @intent AS id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
   COMMIT;
   SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
   RETURN;
  END;');
DECLARE @newSubmission nvarchar(100)=N'  IF @id IS NULL BEGIN'+NCHAR(10)+N'   SET @id=NEWID();';
SET @definition=REPLACE(@definition,NCHAR(13),N'');
IF CHARINDEX(@newSubmission,@definition)=0 THROW 51000,'Domain Experience procedure differs from migration 125.',1;
SET @definition=REPLACE(@definition,@newSubmission,N'  IF @id IS NULL BEGIN'+NCHAR(10)+N'   SET @id=@intent;');
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
