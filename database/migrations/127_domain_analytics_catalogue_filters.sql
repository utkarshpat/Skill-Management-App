DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessDomainExperience'));
DECLARE @employee nvarchar(150)=N'  @employee nvarchar(100)=JSON_VALUE(@payload,''$.employee'')';
DECLARE @scopeCheck nvarchar(150)=N' IF (JSON_VALUE(@payload,''$.scopeId'') IS NOT NULL AND @scope IS NULL)';
DECLARE @domainMatch nvarchar(150)=N'   AND (ISNULL(@domain,N'''')=N'''' OR CHARINDEX(@domain,d.name)>0)';
DECLARE @industryMatch nvarchar(150)=N'AND (ISNULL(@industry,N'''')=N'''' OR CHARINDEX(@industry,i.name)>0)';
DECLARE @projection nvarchar(150)=N'  (SELECT COUNT(*) FROM #results) AS total';
IF @definition IS NULL OR CHARINDEX(@employee,@definition)=0 OR CHARINDEX(@scopeCheck,@definition)=0
 OR CHARINDEX(@domainMatch,@definition)=0 OR CHARINDEX(@industryMatch,@definition)=0 OR CHARINDEX(@projection,@definition)=0
 THROW 51000,'Business Domain Experience differs from migration 125.',1;
SET @definition=REPLACE(@definition,@employee,N'  @domainId uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,''$.domainId'')),
  @industryId uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,''$.industryId'')),
  @domainLabel nvarchar(100),@industryLabel nvarchar(100),
'+@employee);
SET @definition=REPLACE(@definition,@scopeCheck,N' IF JSON_VALUE(@payload,''$.domainId'') IS NOT NULL BEGIN
  SELECT @domainLabel=name FROM dbo.DomainExperienceTerm WHERE account_id=@account_id AND id=@domainId AND kind=''DOMAIN'';
  IF @domainLabel IS NULL THROW 51000,''Choose a valid work domain.'',1;
 END;
 IF JSON_VALUE(@payload,''$.industryId'') IS NOT NULL BEGIN
  SELECT @industryLabel=name FROM dbo.DomainExperienceTerm WHERE account_id=@account_id AND id=@industryId AND kind=''INDUSTRY'';
  IF @industryLabel IS NULL THROW 51000,''Choose a valid industry.'',1;
 END;
'+@scopeCheck);
SET @definition=REPLACE(@definition,@domainMatch,N'   AND (@domainId IS NULL OR d.id=@domainId)
'+@domainMatch);
SET @definition=REPLACE(@definition,@industryMatch,N'AND (@industryId IS NULL OR i.id=@industryId) '+@industryMatch);
SET @definition=REPLACE(@definition,@projection,N'  @domainLabel AS domainLabel,@industryLabel AS industryLabel,
  JSON_QUERY(CASE WHEN JSON_VALUE(@payload,''$.includeTerms'')=''true'' THEN COALESCE(
   (SELECT id,kind,name FROM dbo.DomainExperienceTerm WHERE account_id=@account_id ORDER BY kind,name FOR JSON PATH),N''[]'') END) AS terms,
'+@projection);
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
