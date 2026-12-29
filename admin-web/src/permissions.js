// Client presentation policy only. The server remains authoritative for every API action.
const ROUTE_POLICY = {
 '/org': ['org.read'], '/org/institution-reports':['billing.read','report.read'], '/org/accounts': ['account.manage'],
 '/org/classes': ['class.read','class.manage','account.manage','billing.manage'], '/org/classes/:id': ['class.read','class.manage','account.manage','billing.manage'],
 '/org/academic':['academic.manage'], '/org/courses':['course.read'], '/org/courses/:id':['course.read'], '/org/courses/:id/learn':['course.read'], '/org/library/:id':['course.read'],
 '/org/assignments':['assignment.read'], '/org/knowledge-bases':['knowledge.manage'], '/org/teaching-tools':['teaching_tools.manage'],
 '/org/teacher-training':['training.read'], '/org/teacher-training/:id':['training.read'],
 '/org/works':['work.read'], '/org/works/data':['report.read'], '/org/public-shares':['public_share.review'], '/org/hackathon':['hackathon.review'],
 '/org/inbox':['notify.manage'], '/org/student-orders':['account.manage','billing.manage'],
 '/org/billing-packages':['billing.manage'], '/org/recharge':['billing.manage'], '/org/invoices':['invoice.read'], '/org/contracts':['contract.read'], '/org/guardian-links':['guardian.read'], '/org/student-protection':['student_protection.read'], '/org/privacy-requests':['privacy.review'], '/org/safety-reports':['safety_report.review_org'], '/org/creative-materials':['creative_material.read','creative_material.manage'], '/org/promo-materials':['material.read'], '/org/mp-notify':['notify.manage','guardian.read'],
 '/org/permission-audit-logs':['audit.read'],
 '/admin':['platform.manage'], '/admin/operations':['operations.read'], '/admin/orgs':['org.manage'], '/admin/guardian-links':['guardian.read'], '/admin/safety-reports':['safety_report.aggregate'], '/admin/orgs/:id':['org.manage'], '/admin/org-region-accounts':['org.read','report.read'],
 '/admin/users':['account.manage'], '/admin/platform-admins':['account.manage'], '/admin/courses':['course.read'], '/admin/courses/:id':['course.read'],
 '/admin/plaza':['course.manage'], '/admin/teacher-trainings':['material.manage','training.read'], '/admin/teacher-trainings/:id':['material.manage','training.read'],
 '/admin/knowledge-bases':['knowledge.manage'], '/admin/creative-materials':['creative_material.read','creative_material.manage'], '/admin/promo-materials':['material.manage'],
 '/admin/works':['work.read'], '/admin/public-shares':['public_share.supervise'], '/admin/hackathon':['hackathon.review'], '/admin/inbox':['notify.manage'], '/admin/mcp-connectors':['teaching_tools.manage'],
 '/admin/usage-records':['billing.read','report.read'], '/admin/recharge':['billing.manage'], '/admin/invoices':['invoice.read'], '/admin/contracts':['contract.read'], '/admin/billing':['billing.manage','ai.manage'],
 '/admin/login-logs':['audit.read'], '/admin/permission-audit-logs':['audit.read'], '/admin/mp-visitors':['report.read'], '/admin/wechat-mini':['guardian.read'],
 '/admin/region-watch':['report.read'], '/admin/course-access-anomalies':['audit.read'], '/admin/risk-disabled-users':['account.manage'], '/admin/course-access-rate-limits':['platform.manage'], '/admin/shared-ip':['audit.read'],
};

export function normalizeSessionUser(session) {
 if (!session?.user || typeof session.user !== 'object') return null;
 const caps=Array.isArray(session.capabilities)?session.capabilities:session.user.capabilities;
 return {...session.user,capabilities:Array.isArray(caps)?[...new Set(caps.filter(c=>typeof c==='string'&&c.length>0))]:[],org_name:session.org?.name||'',org:session.org||null};
}
export function can(user, permission) {
 if (!user||!Array.isArray(user.capabilities)) return false;
 const required=Array.isArray(permission)?permission:[permission];
 return required.length>0&&required.every(p=>typeof p==='string'&&user.capabilities.includes(p));
}
function pathnameOf(path) {return String(path||'').split(/[?#]/)[0].replace(/\/+$/,'')||'/';}
function matchPattern(pattern,path) {
 const a=pattern.split('/');const b=path.split('/');
 return a.length===b.length&&a.every((p,i)=>p.startsWith(':')?!!b[i]:p===b[i]);
}
export function canAccessRoute(user,path) {
 const url=pathnameOf(path);
 const role=url==='/org'||url.startsWith('/org/')?'org_admin':url==='/admin'||url.startsWith('/admin/')?'platform_admin':null;
 if (!role||user?.role!==role) return false;
 const pattern=Object.hasOwn(ROUTE_POLICY,url)?url:Object.keys(ROUTE_POLICY).find(p=>p.includes(':')&&matchPattern(p,url));
 return !!pattern&&can(user,ROUTE_POLICY[pattern]);
}
export function filteredNav(user,nav) {return nav.map(group=>({...group,items:group.items.filter(i=>canAccessRoute(user,i.to))})).filter(group=>group.items.length>0);}
export function homeForRole(role) {return role==='platform_admin'?'/admin':role==='org_admin'?'/org':['teacher','student'].includes(role)?'/org/desktop-required':'/login';}
export function firstAllowedRoute(user) {
 const home=homeForRole(user?.role);
 if (home==='/login'||home==='/org/desktop-required'||canAccessRoute(user,home)) return home;
 return Object.keys(ROUTE_POLICY).find(p=>!p.includes(':')&&canAccessRoute(user,p))||null;
}
export function canEditCourse(user,course,scope) {
 if (!can(user,'course.manage')||!course) return false;
 return scope==='platform'?user.role==='platform_admin':scope==='org'&&user.role==='org_admin'&&course.source==='school'&&Number(course.org_id)===Number(user.org_id);
}
export function canDuplicateCourse(user,scope) {return can(user,'course.manage')&&(scope==='platform'?user.role==='platform_admin':scope==='org'&&user.role==='org_admin');}
