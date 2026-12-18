-- Certificate-only requests use the same governed submission and review path.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CapabilitySubmissionWorkspace')),@old nvarchar(max);
SET @old=N'(SELECT COUNT(*) FROM OPENJSON(@payload,''$.skills'')) NOT BETWEEN 1 AND 10 OR (SELECT COUNT(*) FROM OPENJSON(@payload,''$.certifications''))>10';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected capability item count validation.',1;
SET @sql=REPLACE(@sql,@old,N'(SELECT COUNT(*) FROM OPENJSON(@payload,''$.skills''))>10 OR (SELECT COUNT(*) FROM OPENJSON(@payload,''$.certifications''))>10 OR (NOT EXISTS(SELECT 1 FROM OPENJSON(@payload,''$.skills'')) AND NOT EXISTS(SELECT 1 FROM OPENJSON(@payload,''$.certifications'')))');
SET @old=N'skillIds IS NULL OR NOT EXISTS(SELECT 1 FROM OPENJSON(skillIds))';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected capability link validation.',1;
SET @sql=REPLACE(@sql,@old,N'skillIds IS NULL OR LEFT(LTRIM(skillIds),1)<>''['' OR (SELECT COUNT(*) FROM OPENJSON(skillIds))>10');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO

-- Preserve the submission-state guard for individual credential writes. Skill links are optional.
CREATE OR ALTER TRIGGER dbo.CertificationRelatedSkillRequired ON dbo.CertificationRecord AFTER INSERT,UPDATE AS BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted c LEFT JOIN deleted d ON d.account_id=c.account_id AND d.id=c.id WHERE c.status='SUBMITTED' AND (d.id IS NULL OR d.status<>'SUBMITTED') AND NOT EXISTS(SELECT 1 FROM dbo.CapabilitySubmissionItem i JOIN dbo.CapabilitySubmission b ON b.account_id=i.account_id AND b.id=i.submission_id WHERE i.account_id=c.account_id AND i.kind='CERTIFICATION' AND i.record_id=c.id AND i.needs_review=1 AND b.person_id=c.person_id AND b.status='SUBMITTING')) THROW 51012,'Submit credentials through their capability request.',1;
END;
GO
