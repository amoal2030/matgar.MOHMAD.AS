# توثيق قواعد أمان Firestore — منصة مِتجار | METJAR (المرحلة الثانية)

> **تنبيه إلزامي:** وجود ملف `firestore.rules` و`firebase-blueprint.json` محلياً داخل المشروع هو **تصميم ومخطط أمان محلي فقط**، ولا يعني أن قاعدة البيانات الحية (`ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463`) محدثة حتى تتم مراجعة القواعد واعتمادها ونشرها يدوياً من Firebase Console.

---

## 1. البنية العامة ومبدأ الرفض الافتراضي

- **`match /{document=**} { allow read, write: if false; }`**:
  أول قاعدة داخل `/databases/{database}/documents` تفرض الرفض التلقائي لكل مجموعة أو مسار لم يُذكر صراحةً.
- **منع تزوير المعرّفات (`isValidId` و`isValidSlug`)**:
  - كل معرّف مستند (`uid`, `code`, `orgId`, `storeId`, `branchId`, `createdByUid`, `managerUid`) مقيد بالطول `1..128` والنمط `^[a-zA-Z0-9_\-]+$`.
  - كل `slug` للمؤسسة أو المتجر مقيد بالطول `2..64` وبأحرف إنجليزية صغيرة وأرقام وشرطات (`^[a-z0-9]+(?:-[a-z0-9]+)*$`).
- **اشتراط توثيق البريد (`isEmailVerified`)**:
  لا تُقبل أي قراءة أو كتابة حساسة بدون `request.auth != null && request.auth.token.email_verified == true && request.auth.token.email is string`.

---

## 2. دوال الهوية والعزل

- **`isPlatformAdmin()`**:
  يشترط مجتمعاً:
  1. البريد المؤكد في رمز المصادقة (`request.auth.token.email_verified == true`).
  2. تطابق البريد (بأحرف صغيرة) مع `amoal2030@gmail.com`.
  3. وجود مستند المستخدم `users/$(request.auth.uid)` بحالة `status == 'active'` ودور `role == 'platform_admin'`.
- **`isOrgMember(orgId)` و`isOrgManager(orgId)` و`isActiveOrgManager()`**:
  تتحقق من انتماء المستخدم النشط ومطابقة `organizationId` تماماً لعزل المؤسسات.
- **`isBranchMember(orgId, branchId)` و`isBranchManager(orgId, branchId)`**:
  تتحققان من انتماء المستخدم إلى المؤسسة والفرع المحددين معاً.

---

## 3. المجموعات المحمية

### أ) `/users/{uid}`
- **`allow get`**: المالك الموثّق أو `isPlatformAdmin()` (تعمل حتى قبل وجود المستند لاكتشاف غيابه وإنشاء سجل `customer`).
- **`allow list`**: مقصورة على `isPlatformAdmin()` وضمن أدوار المؤسسات والفروع فقط (`role in ['org_manager', 'branch_manager', 'staff']`)، ويستحيل استعراض قائمة العملاء (`customer`) أو سحب عناوين البريد.
- **`allow create`**: للعميل الجديد الموثّق فقط (`role == 'customer'`, `organizationId == null`, `branchId == null`, `permissions == []`, `status == 'active'`).
- **`allow update`**: مقيّد بالمالك الموثّق النشط لتعديل `displayName` و`updatedAt` و`lastLoginAt` فقط. **يُمنع على أي عميل (`Client SDK`) بما في ذلك `platform_admin` تعديل `role` أو `organizationId` أو `branchId` أو `permissions` أو `status` أو `emailVerified`**؛ وتتم التغييرات الإدارية الحساسة حصراً عبر Backend موثوق (`POST /api/admin/users/access`) باستخدام Firebase Admin SDK.

### ب) `/invitations/{code}`
- **`allow get`**: يبدأ الشرط بتقييم `isPlatformAdmin()` قبل الوصول إلى `resource.data` (بحيث لا يتحول غياب الرمز إلى خطأ تقييم غير متوقع عند فحصه من مدير المنصة)، مع التحقق من `resource != null` للمدعو (بريد مؤكد مطابق + `pending` + غير منتهية) أو `isOrgManager(existing().organizationId)` لدعوات `branch_manager`/`staff` فقط.
- **`allow list`**: المدعو لدعواته النشطة غير المنتهية، أو `isPlatformAdmin()` لجميع الدعوات، أو `isActiveOrgManager()` لدعوات مؤسسته لأدوار `branch_manager`/`staff` فقط.
- **`allow create`**: `isPlatformAdmin()` لدعوات `org_manager` (مع التحقق من وجود المؤسسة `/organizations/{organizationId}` وكون `branchId == null`)، أو `isPlatformAdmin()` / `isOrgManager(orgId)` لدعوات `branch_manager`/`staff` مع التحقق الإلزامي من وجود المؤسسة ووجود الفرع `/branches/{branchId}` وتبعيته الصريحة لنفس `organizationId`.
- **`allow update`**: إلغاء دعوة `pending -> revoked` فقط. **يُمنع على المتصفح استهلاك الدعوة أو ترقية `role`؛ ويجب تنفيذ القبول عبر Backend موثوق (`POST /api/invitations/accept`) باستخدام Firebase Admin SDK.**

### ج) `/organizations/{orgId}` و`/organizationSlugs/{slug}` (المرحلة الثانية)
- **`allow get`**: `isPlatformAdmin()` أو `isOrgMember(orgId)` فقط (لا يطلع عميل أو مؤسسة أخرى على بيانات أي مؤسسة).
- **`allow list`**: `isPlatformAdmin()` أو `isActiveOrgManager()` لمؤسسته فقط (`existing().id == callerDoc().organizationId`).
- **`allow create`**: `isPlatformAdmin()` فقط، مع فرض `managerUid == null`، وحجز معرّف `slug` ذرياً في `/organizationSlugs/{slug}` عبر `existsAfter` و`getAfter` لمنع التكرار عند العمليات المتزامنة.
- **`allow update`**: `isPlatformAdmin()` فقط لتعديل البيانات الأساسية وتفعيل/تعطيل المؤسسة (`active`/`inactive`)، مع قفل `managerUid` و`id` و`createdByUid` و`createdAt`، واشتراط حجز قفل `slug` الجديد ذرياً عند تغييره (مع السماح بتحرير القفل القديم داخل نفس المعاملة).

### د) `/stores/{storeId}` و`/storeSlugs/{slug}` (المرحلة الثانية)
- **`allow get` و`allow list`**: `isPlatformAdmin()` أو أعضاء/مدير المؤسسة المالكة للمتجر فقط.
- **`allow create`**: `isPlatformAdmin()` فقط، مع التحقق عبر `existsAfter` من وجود المؤسسة المرتبطة وحجز معرّف `slug` ذرياً في `/storeSlugs/{slug}` مع تطابق كل من `storeId` و`organizationId` لمنع التكرار المتزامن أو تضارب المؤسسة.
- **`allow update`**: `isPlatformAdmin()` فقط لتعديل بيانات المتجر أو حالته (`active`/`draft`/`suspended`)، مع قفل `organizationId` لمنع نقل المتجر بين المؤسسات، وحجز قفل `slug` الجديد ذرياً عند تغييره مع تطابق `organizationId`.

### هـ) `/branches/{branchId}` (قواعد العزل للعرض والمرحلة الثالثة)
- **`allow get` و`allow list`**: `isPlatformAdmin()`، أو `org_manager` لمؤسسته فقط، أو `branch_manager`/`staff` لفرعه فقط.
- **`allow create`**: `isPlatformAdmin()` أو `org_manager` لمؤسسته فقط، مع التحقق من وجود المؤسسة، وإذا كان `storeId != null` يُشترط وجود `/stores/{storeId}` وتطابق `stores/{storeId}.organizationId == incoming().organizationId` (مع السماح بإنشاء فرع دون متجر عندما `storeId == null`).
- **`allow update`**: `isPlatformAdmin()` أو `isOrgManager(existing().organizationId)` مع قفل `organizationId` و`managerUid`، وإذا كان `incoming().storeId != null` يُشترط وجود `/stores/{storeId}` وتطابق `stores/{storeId}.organizationId == existing().organizationId` لمنع نقل الفرع إلى متجر تابع لمؤسسة أخرى.
- **`allow delete`**: مغلق (`false`) في جميع المجموعات (باستثناء تحرير قفل `slug` القديم في `/organizationSlugs` و`/storeSlugs` حصراً داخل معاملة تغيير `slug` للمؤسسة/المتجر).

---

## 4. العمليات التي تتطلب Backend موثوق
1. **قبول دعوة `org_manager` وتفعيلها (`POST /api/invitations/accept`)**:
   - التحقق من Firebase ID Token عبر Admin SDK.
   - التحقق من الدعوة (`pending`، غير منتهية الصلاحية، تطابق البريد المؤكد، `role == 'org_manager'`).
   - تنفيذ معاملة ذرية في Firestore (`ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463`):
     - تحديث `invitations/{code}` إلى `status: 'accepted'` مع `usedByUid` و`usedAt`.
     - تحديث `users/{uid}` إلى `role: 'org_manager'` و`organizationId`.
     - تحديث `organizations/{orgId}` لتعيين `managerUid: uid`.
2. **تعديل أدوار/نطاق/صلاحيات/حالة المستخدمين إدارياً (`POST /api/admin/users/access`)**:
   - التحقق من هوية `platform_admin` (`amoal2030@gmail.com`) عبر Admin SDK.
   - تحديث `users/{targetUid}` ومزامنة `organizations/{orgId}.managerUid` ذرياً.
3. **إرسال رسائل الدعوة عبر البريد الإلكتروني فعلياً**.
4. **إدارة العمليات المالية والطلبات والمخزون في المراحل اللاحقة**.

