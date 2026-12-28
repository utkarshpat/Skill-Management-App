-- Evaluate the current catalogue at review time, including amendments opened by another reviewer.
CREATE OR ALTER FUNCTION dbo.CertificateCatalogueStatus(
 @account uniqueidentifier,@name nvarchar(200),@provider nvarchar(120),@category nvarchar(80)
) RETURNS varchar(20)
AS
BEGIN
 IF EXISTS(SELECT 1 FROM dbo.CredentialDefinition d JOIN dbo.CredentialProvider p
  ON p.account_id=d.account_id AND p.id=d.provider_id
  WHERE d.account_id=@account AND d.active=1 AND p.active=1
   AND d.name COLLATE Latin1_General_100_CI_AS=@name COLLATE Latin1_General_100_CI_AS
   AND p.name COLLATE Latin1_General_100_CI_AS=@provider COLLATE Latin1_General_100_CI_AS
   AND d.category COLLATE Latin1_General_100_CI_AS=@category COLLATE Latin1_General_100_CI_AS)
  RETURN 'LISTED';
 DECLARE @status varchar(20);
 SELECT TOP(1) @status=m.status FROM dbo.MasterAmendment m
 JOIN dbo.CredentialProvider p ON p.account_id=m.account_id
  AND p.id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(m.definition,'$.providerId'))
 WHERE m.account_id=@account AND m.type='CERTIFICATION' AND m.is_new=1
  AND p.name COLLATE Latin1_General_100_CI_AS=@provider COLLATE Latin1_General_100_CI_AS
  AND LTRIM(RTRIM(JSON_VALUE(m.definition,'$.name'))) COLLATE Latin1_General_100_CI_AS=LTRIM(RTRIM(@name)) COLLATE Latin1_General_100_CI_AS
 ORDER BY CASE WHEN m.status='SUBMITTED' THEN 0 ELSE 1 END,m.created_at DESC,m.id;
 RETURN COALESCE(@status,'UNLISTED');
END;
GO
-- Both individual and combined decisions use CertificationWorkspace under the workspace lock.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CertificationWorkspace',N'P')),
 @guard nvarchar(max)=N'IF @operation IN(''APPROVE'',''REQUEST_CHANGES'',''REJECT'') UPDATE dbo.CertificationRecord',
 @projection nvarchar(max)=N'c.certification_name AS certificationName,c.provider,c.category,';
IF @sql IS NULL OR CHARINDEX(@guard,@sql)=0 OR CHARINDEX(@projection,@sql)=0
 THROW 51000,'Unexpected certificate review definition.',1;
SET @sql=REPLACE(@sql,@guard,N'IF @operation=''APPROVE'' AND EXISTS(
 SELECT 1 FROM dbo.CertificationRecord c WHERE c.account_id=@account_id AND c.id=@id
 AND dbo.CertificateCatalogueStatus(c.account_id,c.certification_name,c.provider,c.category)<>''LISTED''
) THROW 51018,''The certificate must match an approved catalogue entry before approval.'',1;
 '+@guard);
SET @sql=REPLACE(@sql,@projection,@projection+N'CASE WHEN c.status=''SUBMITTED'' AND c.person_id<>@actor_id THEN dbo.CertificateCatalogueStatus(c.account_id,c.certification_name,c.provider,c.category) END AS catalogueStatus,');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CapabilitySubmissionWorkspace',N'P')),
 @projection nvarchar(max)=N'JSON_QUERY((SELECT i.record_id AS id,c.revision,';
IF @sql IS NULL OR CHARINDEX(@projection,@sql)=0
 THROW 51000,'Unexpected combined review definition.',1;
SET @sql=REPLACE(@sql,@projection,@projection+N'CASE WHEN b.status=''SUBMITTED'' AND i.needs_review=1 AND b.person_id<>@actor_id THEN dbo.CertificateCatalogueStatus(c.account_id,c.certification_name,c.provider,c.category) END AS catalogueStatus,');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
