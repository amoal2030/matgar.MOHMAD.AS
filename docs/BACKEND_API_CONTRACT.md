# عقد الـ Backend الموثوق — المرحلة الثانية (مِتجار | METJAR)

هذا العقد يوثق نقطة النهاية المطلوب تشغيلها في بيئة Backend موثوقة (Express / Cloud Run / Cloud Functions + Firebase Admin SDK) مرتبطة بالمشروع `metjar-platform` وقاعدة البيانات المسماة `ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463`.

> **حالة التنفيذ الحالية:** تم تنفيذ خادم Backend الموثوق في `server.ts` و`server/invitationAcceptService.ts` عبر Express وFirebase Admin SDK (ADC)، ويشمل نقطتي `POST /api/invitations/inspect` و`POST /api/invitations/accept`. يتطلب التشغيل الإنتاجي منح حساب الخدمة الصلاحيات الموثقة (`roles/datastore.user` و`roles/firebaseauth.viewer`) على مشروع `metjar-platform`.

---

## 1. نقطة فحص وقبول دعوة مدير المؤسسة: `POST /api/invitations/inspect` و`POST /api/invitations/accept`

### الترويسة المطلوبة
```http
Authorization: Bearer <Firebase_ID_Token>
Content-Type: application/json
```

### جسم الطلب (`Request Body`)
```json
{
  "code": "MJ_ORG_A8K2P9Q4R7M2"
}
```

### خطوات التحقق الإلزامية في الخادم (Admin SDK)
1. فك والتحقق من `Firebase ID Token` باستخدام `adminAuth.verifyIdToken(idToken, true)` (مع التحقق من عدم إلغائه).
2. التأكد من `decoded.email_verified === true` ووجود `decoded.email`.
3. التحقق من تنسيق `code` (`^[a-zA-Z0-9_-]{6,64}$`).
4. تنفيذ **معاملة ذرية واحدة** (`db.runTransaction`) على قاعدة `ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463` تشمل قراءة وتحديث الدعوة والمستخدم والمؤسسة (والفرع عند الحاجة):
   - قراءة `/invitations/{code}` والتحقق من وجودها، وأن `status === 'pending'`، وأن `expiresAt.toMillis() > Date.now()`، وأن `email === decoded.email.toLowerCase()`.
   - قراءة `/users/{decoded.uid}` والتحقق من أن الحساب موجود وحالته `active` ودوره الحالي `customer` فقط وغير مرتبط بأي `organizationId` أو `branchId`.
   - **التحقق الإلزامي من المؤسسة:** قراءة `/organizations/{invite.organizationId}` والتحقق من **وجودها الفعلي** في Firestore؛ إذا كانت غير موجودة تُرفض العملية فوراً برمز `404 org-not-found`.
   - **منع الاستحواذ أو استبدال مدير مؤسسة قائم:** إذا كان `invite.role === 'org_manager'`، يجب التحقق من أن `organizations/{invite.organizationId}.managerUid === null`؛ وإذا كان `managerUid` مرتبطاً بأي مدير آخر (`managerUid !== null && managerUid !== decoded.uid`) تُرفض العملية فوراً برمز `409 org-manager-already-assigned`.
   - **التحقق من الفرع لدعوات الفروع (`branch_manager` / `staff`):** قراءة `/branches/{invite.branchId}` والتحقق من وجوده وتطابق `branch.organizationId === invite.organizationId` (وأن `branch.managerUid === null` عند قبول `branch_manager`).
   - **التحديث الذري في المعاملة نفسها:**
     - تحديث `/invitations/{code}`: `{ status: 'accepted', usedByUid: decoded.uid, usedAt: FieldValue.serverTimestamp() }`.
     - تحديث `/users/{decoded.uid}`: `{ role: invite.role, organizationId: invite.organizationId, branchId: invite.branchId ?? null, permissions: invite.permissions ?? [], updatedAt: FieldValue.serverTimestamp() }`.
     - إذا كان `invite.role === 'org_manager'`: تحديث `/organizations/{invite.organizationId}`: `{ managerUid: decoded.uid, updatedAt: FieldValue.serverTimestamp() }`.
     - إذا كان `invite.role === 'branch_manager'`: تحديث `/branches/{invite.branchId}`: `{ managerUid: decoded.uid, updatedAt: FieldValue.serverTimestamp() }`.

### الاستجابة المتوقعة (`200 OK`)
```json
{
  "success": true,
  "invitation": {
    "id": "MJ_ORG_A8K2P9Q4R7M2",
    "code": "MJ_ORG_A8K2P9Q4R7M2",
    "email": "manager@example.com",
    "role": "org_manager",
    "organizationId": "org_abc123",
    "status": "accepted"
  }
}
```

### رموز الأخطاء القياسية
- `401 unauthenticated`: رمز المصادقة مفقود أو منتهٍ.
- `403 email-not-verified`: البريد غير مؤكد في Firebase Auth.
- `403 invite-email-mismatch`: البريد الحالي لا يطابق البريد المدعو.
- `404 invite-not-found`: رمز الدعوة غير موجود.
- `404 org-not-found` / `404 branch-not-found`: المؤسسة أو الفرع المرتبط بالدعوة غير موجود في قاعدة البيانات.
- `409 invite-already-used` / `409 invite-role-conflict`: الدعوة مستخدمة مسبقاً أو الحساب يملك دوراً إدارياً بالفعل.
- `409 org-manager-already-assigned` / `409 branch-manager-already-assigned`: المؤسسة أو الفرع مرتبط بمدير آخر بالفعل.
- `409 branch-org-mismatch`: الفرع المحدد في الدعوة لا يتبع المؤسسة المحددة.
- `410 invite-expired`: انتهت صلاحية الدعوة.

---

## 2. نقطة إدارة صلاحيات المستخدمين لمدير المنصة: `POST /api/admin/users/access`

> **سبب وجود العقد:** تمنع قواعد Firestore (`users/{uid} allow update`) تعديل `role` أو `organizationId` أو `branchId` أو `permissions` أو `status` من `Client SDK` حتى لمدير المنصة، وتقصر ذلك على Backend الموثوق (`Firebase Admin SDK`) لضمان الحوكمة واتساق ربط `organizations.managerUid`.

### الترويسة المطلوبة
```http
Authorization: Bearer <Platform_Admin_Firebase_ID_Token>
Content-Type: application/json
```

### جسم الطلب (`Request Body`)
```json
{
  "targetUid": "uid_target_user",
  "role": "org_manager",
  "organizationId": "org_abc123",
  "branchId": null,
  "permissions": [],
  "status": "active"
}
```

### خطوات التحقق الإلزامية في الخادم (Admin SDK)
1. التحقق من `Firebase ID Token` عبر `adminAuth.verifyIdToken(idToken, true)` والتأكد من `decoded.email_verified === true` و`decoded.email.toLowerCase() === 'amoal2030@gmail.com'`.
2. التحقق من وجود مستند `users/{decoded.uid}` بدور `platform_admin` وحالة `active`.
3. رفض أي محاولة لإنشاء أو تعديل مستخدم يملك دور `platform_admin` أو تمرير `role === 'platform_admin'`.
4. تنفيذ معاملة ذرية (`db.runTransaction`) على قاعدة `ai-studio-fe68ec70-bf9c-4d30-8e50-a6a4ba5c0463`:
   - التحقق من توافق `organizationId` و`branchId` و`permissions` حسب الدور المطلوب.
   - تحديث `/users/{targetUid}` مع `updatedAt: FieldValue.serverTimestamp()`.
   - مزامنة `/organizations/{organizationId}.managerUid` عند تعيين أو سحب دور `org_manager`.

---

## 3. حجز المعرّف المختصر (`Slug`) ذرياً

- تُحجز معرّفات المؤسسات في `/organizationSlugs/{slug}` ومعرّفات المتاجر في `/storeSlugs/{slug}` داخل `runTransaction` بالتزامن مع قواعد `existsAfter` / `getAfter` في `firestore.rules`.
- عند تفعيل Backend لإنشاء المؤسسات/المتاجر مستقبلاً، يجب أن تحافظ المعاملة الخادمية على تحديث/حذف مستندات القفل في المجموعتين نفسهما لضمان الفرادة الذرية.

