import {brand,brandText,applyBrandTheme} from './brand.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, Building2, Users, BookOpen, Layers, GraduationCap, FolderKanban, FileText, Trophy, Inbox,
  Wallet, Receipt, CreditCard, Gift, Megaphone, Settings2, Library, ShieldCheck, ScrollText,
  Activity, UserX, Gauge, Store, UserCog, BarChart3, ClipboardCheck, PackageOpen, Sparkles, KeyRound, CircleDollarSign,
  Presentation, MessagesSquare, Network, AlertTriangle, MapPinned, Share2,
} from 'lucide-react';
import { AuthContext, api, auth, ApiError } from './api.js';
import {authStage,secureAuthOrigin,fullSessionResponse,factorPayload,safeAuthError} from './pages/account-security-policy.js';
import { canAccessRoute, filteredNav, firstAllowedRoute, normalizeSessionUser } from './permissions.js';
import {institutionSecureTransport} from './pages/institution-secure-transport.js';
import {OrgSafetyReports,AdminSafetyReports,SafetyReportSecureRequired} from './pages/SafetyReportsPage.jsx';
import AdminOperations,{OperationsSecureRequired} from './pages/OperationsPage.jsx';
import {isOperationsPath} from './pages/operations-policy.js';
import {OrgStudentProtection} from './pages/StudentProtectionPage.jsx';
import {OrgPrivacyRequests,PrivacySecureRequired} from './pages/PrivacyRequestsPage.jsx';
import {OrgInstitutionReports,InstitutionReportsSecureRequired} from './pages/InstitutionReportsPage.jsx';
import {OrgContracts,AdminContracts} from './pages/ContractPages.jsx';
import {OrgInvoices,AdminInvoices} from './pages/InvoicePages.jsx';
import PermissionAuditPage from './pages/PermissionAuditPage.jsx';
import { bindAuth, ToastProvider, ConfirmProvider, AppShell, Loading, Button, EmptyState } from './components.jsx';
import LoginPage from './pages/LoginPage.jsx';
import OrgAcademic from './pages/AcademicPage.jsx';
import AccountSecurityPanel from './pages/AccountSecurityPanel.jsx';
import {
  OrgHome, OrgAccounts, OrgClasses, OrgClassDetail, OrgBillingPackages, OrgStudentOrders, OrgRecharge,
  OrgTeacherTraining, OrgTrainingDetail, OrgPromoMaterials, OrgHackathon, OrgInbox,
} from './pages/OrgPages.jsx';
import { OrgCourses, OrgCourseDetail, OrgCourseReader } from './pages/OrgCourses.jsx';
import { OrgWorks } from './pages/OrgWorks.jsx';
import { OrgPublicShares, AdminPublicShares } from './pages/PublicShareReview.jsx';
import OrgAssignmentOverview from './pages/OrgAssignmentOverview.jsx';
import { OrgTeachingTools } from './pages/PlatformCourses.jsx';
import {
  SuperDashboard, SuperOrgs, SuperOrgDetail, SuperUsers, SuperCourses, SuperCourseDetail, SuperPlaza,
  SuperTrainings, SuperTrainingDetail, SuperBilling, SuperSettings, SuperStudentMediaPolicy, SuperUsage, SuperRecharge, SuperWorks, SuperHackathon,
  SuperInbox, SuperLoginLogs, SuperRisk, SuperRateLimits, SuperRegionWatch, SuperAdmins, SuperOrgRegionAccounts,
  SuperSharedIp, SuperConnectors, SuperAccessAnomalies,
} from './pages/PlatformPages.jsx';
import {
  SuperKnowledge, OrgKnowledge, SuperMaterials, SuperPromo, SuperCreativeOrMaterials, OrgCreativeMaterials,
} from './pages/PlatformContent.jsx';

const NAV_ORG = [
  { title: '工作台', items: [{ to: '/org', label: '机构首页', icon: LayoutDashboard, end: true, matchPrefix: '/org' },{to:'/org/institution-reports',label:'机构经营与教学报表',icon:BarChart3}] },
  {
    title: '教学管理',
    items: [
      { to: '/org/classes', label: '班级管理', icon: Users, end: false },
      { to: '/org/academic', label: '教务与课消', icon: ClipboardCheck },
      { to: '/org/accounts', label: '账号管理', icon: UserCog },
      { to: '/org/student-protection', label: '学生保护与机构授权', icon: ShieldCheck },
      { to: '/org/privacy-requests', label: '学生隐私请求', icon: ShieldCheck },
      { to: '/org/safety-reports', label: '安全反馈处理', icon: ShieldCheck },
      { to: '/org/courses', label: '课程中心', icon: BookOpen, end: false },
      { to: '/org/assignments', label: '作业监督', icon: ClipboardCheck },
      { to: '/org/knowledge-bases', label: '知识库', icon: Library },
      { to: '/org/teaching-tools', label: '教学工具', icon: Store },
      { to: '/org/teacher-training', label: '师资培训', icon: GraduationCap, end: false },
    ],
  },
  {
    title: '作品与活动',
    items: [
      { to: '/org/works', label: '作品社区', icon: FolderKanban, end: true },
      { to: '/org/public-shares', label: '公开分享审核', icon: Share2 },
      { to: '/org/works/data', label: '作品数据', icon: BarChart3, end: true },
      { to: '/org/hackathon', label: '黑客松', icon: Trophy },
      { to: '/org/inbox', label: brandText('阿飞提醒'), icon: Inbox },
    ],
  },
  {
    title: '运营与计费',
    items: [
      { to: '/org/student-orders', label: '学员开通', icon: ClipboardCheck },
      { to: '/org/billing-packages', label: '积分套餐', icon: PackageOpen },
      { to: '/org/recharge', label: '积分充值', icon: Wallet },
      { to: '/org/invoices', label: '发票申请', icon: FileText },
      { to: '/org/contracts', label: '合同内容核对', icon: FileText },
      { to: '/org/creative-materials', label: '创意素材库', icon: Layers },
      { to: '/org/promo-materials', label: '宣传物料', icon: Megaphone },
      { to: '/org/permission-audit-logs', label: '权限审计日志', icon: ShieldCheck },
    ],
  },
];

const NAV_ADMIN = [
  { title: '总览', items: [{ to: '/admin', label: '平台概览', icon: LayoutDashboard, end: true, matchPrefix: '/admin' }, {to:'/admin/operations',label:'系统运行监控',icon:Activity}] },
  {
    title: '机构与用户',
    items: [
      { to: '/admin/orgs', label: '机构管理', icon: Building2, matchPrefix: '/admin/orgs' },
      { to: '/admin/contracts', label: '合同管理', icon: FileText },
      { to: '/admin/org-region-accounts', label: '区域账号分布', icon: MapPinned },
      { to: '/admin/users', label: '平台用户', icon: Users },
      { to: '/admin/platform-admins', label: '平台管理员', icon: ShieldCheck },
    ],
  },
  {
    title: '课程与内容',
    items: [
      { to: '/admin/courses', label: '平台课程', icon: BookOpen, end: false },
      { to: '/admin/plaza', label: '课程广场审核', icon: Sparkles },
      { to: '/admin/teacher-trainings', label: '师资培训', icon: GraduationCap, end: false },
      { to: '/admin/knowledge-bases', label: '知识库', icon: Library },
      { to: '/admin/creative-materials', label: '素材中心', icon: Layers },
      { to: '/admin/promo-materials', label: '宣传物料', icon: Megaphone },
    ],
  },
  {
    title: '作品与运营',
    items: [
      { to: '/admin/settings', label: '平台运营设置', icon: Settings2 },
      { to: '/admin/works', label: '作品库', icon: FolderKanban },
      { to: '/admin/public-shares', label: '公开分享监督', icon: Share2 },
      { to: '/admin/hackathon', label: '黑客松审核', icon: Trophy },
      { to: '/admin/inbox', label: '站内信', icon: MessagesSquare },
      { to: '/admin/mcp-connectors', label: '官方市场', icon: Store },
    ],
  },
  {
    title: '计费与用量',
    items: [
      { to: '/admin/usage-records', label: '积分用量', icon: Activity },
      { to: '/admin/recharge', label: '在线充值', icon: CreditCard },
      { to: '/admin/invoices', label: '发票办理记录', icon: FileText },
      { to: '/admin/billing', label: '计费与模型', icon: CircleDollarSign },
    ],
  },
  {
    title: '安全与访问',
    items: [
      { to: '/admin/student-media-policy', label: '学生媒体审核', icon: ClipboardCheck },
      { to: '/admin/login-logs', label: '登录日志', icon: ScrollText },
      { to: '/admin/permission-audit-logs', label: '权限审计日志', icon: ShieldCheck },
      { to: '/admin/safety-reports', label: '安全反馈全局统计', icon: ShieldCheck },
      { to: '/admin/region-watch', label: '区域预警', icon: AlertTriangle },
      { to: '/admin/course-access-anomalies', label: '访问异常', icon: Network },
      { to: '/admin/risk-disabled-users', label: '风控禁用', icon: UserX },
      { to: '/admin/course-access-rate-limits', label: '访问限流', icon: Gauge },
      { to: '/admin/shared-ip', label: '共享 IP 监测', icon: Share2 },
    ],
  },
];

function AuthProvider({children}){
 const [user,setUser]=useState(null),[ready,setReady]=useState(false);
 const generation=useRef(0),pending=useRef(null),transition=useRef(null),logoutDrain=useRef(null);
 const changed=()=>new ApiError('登录会话已变更，请重新操作。',409,'session_changed');
 const endSession=useCallback(expected=>{
   if(typeof expected==='string'&&auth.token&&auth.token!==expected)return;
   ++generation.current;pending.current=null;transition.current=null;auth.clear();setUser(null);
 },[]);
 const logout=useCallback(async()=>{
   const oldToken=auth.token;endSession();
   if(oldToken&&secureAuthOrigin()){const drain=api('/auth/logout',{method:'POST',temporaryToken:oldToken,signal:AbortSignal.timeout(5000)}).catch(()=>{});logoutDrain.current=drain;await drain;if(logoutDrain.current===drain)logoutDrain.current=null;}
 },[endSession]);
 const refresh=useCallback(async()=>{
   const token=auth.token,epoch=generation.current;
   if(!token){setUser(null);setReady(true);return null;}
   if(!secureAuthOrigin()){endSession(token);auth.notice=safeAuthError('auth_https_required');setReady(true);return null;}
   try{
     const res=await api('/auth/me',{expectedToken:token});
     if(epoch!==generation.current||auth.token!==token)return null;
     const next=fullSessionResponse(res)?normalizeSessionUser(res):null;
     if(!next){endSession(token);return null;}
     setUser(next);return next;
   }catch{if(epoch===generation.current&&auth.token===token)setUser(null);return null;}
   finally{setReady(true);}
 },[endSession]);
 useEffect(()=>{void refresh();return()=>{++generation.current;pending.current=null;transition.current=null;};},[refresh]);
 useEffect(()=>{
   const h=()=>{++generation.current;pending.current=null;transition.current=null;setUser(null);};
   window.addEventListener('kaka:unauthorized',h);return()=>window.removeEventListener('kaka:unauthorized',h);
 },[]);
 const finish=useCallback(async(data,op,previous=null)=>{
   const stage=authStage(data);
   const current=()=>generation.current===op;
   if(!current())throw changed();
   if(stage.stage!=='authenticated'){
     if(previous?.kind==='mfa'&&stage.stage!=='password')throw Error('服务器未完成二次验证流程，请重新登录。');
     const id=previous?.id??op;
     pending.current={id,operation:op,kind:stage.stage,token:stage.token,expiresAt:Date.now()+stage.expires_in*1000};
     return {challenge:stage.stage,challengeId:id,expires_in:stage.expires_in};
   }
   // Do not place even the purported normal token in shared localStorage
   // until the server confirms the full authenticated identity.
   const me=await api('/auth/me',{temporaryToken:stage.token});
   if(!current())throw changed();
   const verified=fullSessionResponse(me)?normalizeSessionUser(me):null;
   if(!verified)throw Error('服务器未确认完整账号身份，请重新登录。');
   pending.current=null;auth.set(stage.token);setUser(verified);return verified;
 },[]);
 const login=useCallback(async(account,password)=>{
   if(!secureAuthOrigin())throw new ApiError(safeAuthError('auth_https_required'),403,'auth_https_required');
   const op=++generation.current;pending.current=null;transition.current=op;auth.clear();setUser(null);
   try{
     if(logoutDrain.current)await logoutDrain.current;if(generation.current!==op)throw changed();
     const data=await api('/auth/login',{method:'POST',body:{account,password},temporaryToken:''});
     if(generation.current!==op)throw changed();
     return await finish(data,op);
   }finally{if(transition.current===op)transition.current=null;}
 },[finish]);
 const cancelChallenge=useCallback(id=>{
   const old=pending.current;
   if(!old||old.id!==id)return false;
   ++generation.current;pending.current=null;transition.current=null;
   // Drop this local ticket only. Server logout currently revokes the whole
   // identity, so calling it for a cancelled ticket could revoke newer sessions.
   // The discarded opaque ticket expires server-side.
   return true;
 },[]);
 const continueLogin=useCallback(async(id,input)=>{
   const current=pending.current;
   if(!current||current.id!==id||generation.current!==current.operation||Date.now()>=current.expiresAt){if(current?.id===id)cancelChallenge(id);throw new ApiError(safeAuthError('challenge_expired'),401,'challenge_expired');}
   if(transition.current!==null)throw new ApiError('验证正在进行，请等待。',409,'challenge_busy');
   if(!secureAuthOrigin())throw new ApiError(safeAuthError('auth_https_required'),403,'auth_https_required');
   const op=current.operation,mfa=current.kind==='mfa';
   const body=mfa?factorPayload(input?.type,input?.code):{old_password:input?.old_password,new_password:input?.new_password};
   if(!mfa&&(typeof body.old_password!=='string'||!body.old_password||body.old_password.length>128||typeof body.new_password!=='string'||body.new_password.length<6||body.new_password.length>128||body.old_password===body.new_password))throw Error('请输入当前密码和不同的有效新密码。');
   transition.current=op;
   try{
     const res=await api(mfa?'/auth/mfa/verify':'/auth/password/change',{method:'POST',body,temporaryToken:current.token});
     if(generation.current!==op||pending.current!==current)throw changed();
     if(mfa)return await finish(res,op,current);
     if(res?.ok!==true||res?.requires_relogin!==true)throw Error('服务器尚未确认密码修改，请重新登录。');
     pending.current=null;return {requires_relogin:true};
   }catch(e){
     if(pending.current===current&&generation.current===op&&['session_revoked','token_expired','challenge_expired','invalid_session','invalid_token'].includes(e?.code))cancelChallenge(id);
     throw e;
   }finally{if(transition.current===op)transition.current=null;}
 },[finish,cancelChallenge]);
 const value=useMemo(()=>({user,ready,login,continueLogin,cancelChallenge,logout,endSession,refresh}),[user,ready,login,continueLogin,cancelChallenge,logout,endSession,refresh]);
 return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

bindAuth(() => React.useContext(AuthContext));

function PermissionDenied() {
  const { user, logout } = React.useContext(AuthContext);
  const nav=useNavigate(); const dest=firstAllowedRoute(user);
  return <div className="center-screen" data-testid="permission-denied"><EmptyState icon={ShieldCheck} title="无权访问此页面" desc="当前账号没有此功能的访问权限。请返回有权限的工作台，或联系管理员确认账号角色。"
    action={<div className="row">{dest ? <Button onClick={()=>nav(dest,{replace:true})}>返回工作台</Button> : null}<Button variant="outline" onClick={logout}>退出登录</Button></div>} /></div>;
}

function Guard({ role, children }) {
  const { user, ready } = React.useContext(AuthContext);
  if (!ready) return <Loading text="正在恢复登录状态…" />;
  if (!user) return <Navigate to="/login" replace />;
  if (['teacher','student'].includes(user.role)) return <DesktopOnly />;
  if (role && user.role !== role) return <PermissionDenied />;
  return children;
}

function DesktopOnly() {
  const { user, logout } = React.useContext(AuthContext);
  return (
    <div className="center-screen" data-testid="desktop-only">
      <div className="brand-logo" style={{ width: 54, height: 54, fontSize: 26 }}>{brand.mark}<i /></div>
      <h2>请使用{brand.product_name}桌面端登录</h2>
      <p className="muted" style={{ maxWidth: 400 }}>{user?.name}，老师与学员的创作、课堂和作品空间在桌面客户端里。管理后台仅面向机构管理员与平台管理员。</p>
      <Button variant="outline" onClick={logout}>退出登录</Button>
    </div>
  );
}

function ConsoleLayout({nav}) {
  const {user,endSession}=React.useContext(AuthContext);
  const [securityOpen,setSecurityOpen]=useState(false);
  const location=useLocation();
  const allowed=canAccessRoute(user,location.pathname);
  if(securityOpen)return <AccountSecurityPanel key={user?.id} user={user} onClose={()=>setSecurityOpen(false)} onRelogin={expected=>{setSecurityOpen(false);endSession(expected);}}/>;
  return <AppShell nav={filteredNav(user,nav)} onAccountSecurity={()=>setSecurityOpen(true)}>{allowed?<Outlet />:<PermissionDenied />}</AppShell>;
}
function OrgLayout() { return <ConsoleLayout nav={NAV_ORG} />; }
function AdminLayout() { return <ConsoleLayout nav={NAV_ADMIN} />; }
function DesktopGate() {
  const {user,ready}=React.useContext(AuthContext);
  if(!ready)return <Loading text="正在恢复登录状态…" />;
  if(!user)return <Navigate to="/login" replace />;
  if(['teacher','student'].includes(user.role))return <DesktopOnly />;
  const dest=firstAllowedRoute(user);
  return dest?<Navigate to={dest} replace />:<PermissionDenied />;
}
// 避免额外引入：直接取 react-router 的 Outlet
import { Outlet } from 'react-router-dom';

export default function App() {
  useEffect(()=>{applyBrandTheme();},[]);
  const location=useLocation();
  // Retired product URLs are inert: no authentication provider, network
  // requests, account fields or redirection to another login flow.
  let sensitivePath;try{sensitivePath=decodeURIComponent(location.pathname).replace(/\/+$/,'').toLowerCase();}catch{sensitivePath='';}
  if(/^\/(?:guardian(?:\/|$)|org\/(?:guardian-links|mp-notify)(?:\/|$)|admin\/(?:guardian-links|mp-visitors|wechat-mini)(?:\/|$))/.test(sensitivePath))
    return <main className="center-screen" data-testid="retired-feature-page"><EmptyState icon={ShieldCheck} title="页面不存在" desc="此入口已停用。请使用当前有效的机构或平台工作台。"/></main>;
  if(sensitivePath==='/org/student-protection'&&!institutionSecureTransport(window.location,window.isSecureContext))
    return <main className="center-screen" data-testid="institution-protection-https-required"><EmptyState icon={ShieldCheck} title="需要安全连接" desc="学生保护与机构使用授权须通过可信 HTTPS 连接处理。"/></main>;
  if(isOperationsPath(location.pathname)&&!institutionSecureTransport(window.location,window.isSecureContext))return <OperationsSecureRequired/>;
  // Do not mount regular bearer-backed auth for a direct sensitive-report entry over remote HTTP.
  if(sensitivePath==='/org/privacy-requests'&&!institutionSecureTransport(window.location,window.isSecureContext))return <PrivacySecureRequired/>;
  if(sensitivePath==='/org/institution-reports'&&!institutionSecureTransport(window.location,window.isSecureContext))return <InstitutionReportsSecureRequired/>;
  if(['/org/safety-reports','/admin/safety-reports'].includes(sensitivePath)&&!institutionSecureTransport(window.location,window.isSecureContext))return <SafetyReportSecureRequired/>;
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/org/desktop-required" element={<DesktopGate />} />
            <Route path="/org" element={<Guard role="org_admin"><OrgLayout /></Guard>}>
              <Route index element={<OrgHome />} />
              <Route path="institution-reports" element={<OrgInstitutionReports />} />
              <Route path="accounts" element={<OrgAccounts />} />
              <Route path="student-protection" element={<OrgStudentProtection />} />
              <Route path="privacy-requests" element={<OrgPrivacyRequests />} />
              <Route path="safety-reports" element={<OrgSafetyReports />} />
              <Route path="assignments" element={<OrgAssignmentOverview />} />
              <Route path="knowledge-bases" element={<OrgKnowledge />} />
              <Route path="teaching-tools" element={<OrgTeachingTools />} />
              <Route path="classes" element={<OrgClasses />} />
              <Route path="academic" element={<OrgAcademic />} />
              <Route path="classes/:id" element={<OrgClassDetail />} />
              <Route path="courses" element={<OrgCourses />} />
              <Route path="courses/:id" element={<OrgCourseDetail />} />
              <Route path="courses/:id/learn" element={<OrgCourseReader mode="learn" />} />
              <Route path="library/:id" element={<OrgCourseReader mode="library" />} />
              <Route path="billing-packages" element={<OrgBillingPackages />} />
              <Route path="student-orders" element={<OrgStudentOrders />} />
              <Route path="recharge" element={<OrgRecharge />} />
              <Route path="invoices" element={<OrgInvoices />} />
              <Route path="contracts" element={<OrgContracts />} />
              <Route path="teacher-training" element={<OrgTeacherTraining />} />
              <Route path="teacher-training/:id" element={<OrgTrainingDetail />} />
              <Route path="creative-materials" element={<OrgCreativeMaterials />} />
              <Route path="promo-materials" element={<OrgPromoMaterials />} />
              <Route path="works" element={<OrgWorks tab="community" />} />
              <Route path="public-shares" element={<OrgPublicShares />} />
              <Route path="works/data" element={<OrgWorks tab="data" />} />
              <Route path="hackathon" element={<OrgHackathon />} />
              <Route path="inbox" element={<OrgInbox />} />
              <Route path="permission-audit-logs" element={<PermissionAuditPage scope="org" />} />
            </Route>
            <Route path="/admin" element={<Guard role="platform_admin"><AdminLayout /></Guard>}>
              <Route index element={<SuperDashboard />} />
              <Route path="operations" element={<AdminOperations />} />
              <Route path="orgs" element={<SuperOrgs />} />
              <Route path="safety-reports" element={<AdminSafetyReports />} />
              <Route path="orgs/:id" element={<SuperOrgDetail />} />
              <Route path="org-region-accounts" element={<SuperOrgRegionAccounts />} />
              <Route path="users" element={<SuperUsers />} />
              <Route path="platform-admins" element={<SuperAdmins />} />
              <Route path="courses" element={<SuperCourses />} />
              <Route path="courses/:id" element={<SuperCourseDetail />} />
              <Route path="plaza" element={<SuperPlaza />} />
              <Route path="teacher-trainings" element={<SuperTrainings />} />
              <Route path="teacher-trainings/:id" element={<SuperTrainingDetail />} />
              <Route path="knowledge-bases" element={<SuperKnowledge />} />
              <Route path="creative-materials" element={<SuperCreativeOrMaterials />} />
              <Route path="promo-materials" element={<SuperPromo />} />
              <Route path="works" element={<SuperWorks />} />
              <Route path="public-shares" element={<AdminPublicShares />} />
              <Route path="hackathon" element={<SuperHackathon />} />
              <Route path="inbox" element={<SuperInbox />} />
              <Route path="mcp-connectors" element={<SuperConnectors />} />
              <Route path="usage-records" element={<SuperUsage />} />
              <Route path="recharge" element={<SuperRecharge />} />
              <Route path="invoices" element={<AdminInvoices />} />
              <Route path="contracts" element={<AdminContracts />} />
              <Route path="billing" element={<SuperBilling />} />
              <Route path="settings" element={<SuperSettings />} />
              <Route path="student-media-policy" element={<SuperStudentMediaPolicy />} />
              <Route path="login-logs" element={<SuperLoginLogs />} />
              <Route path="permission-audit-logs" element={<PermissionAuditPage scope="admin" />} />
              <Route path="region-watch" element={<SuperRegionWatch />} />
              <Route path="course-access-anomalies" element={<SuperAccessAnomalies />} />
              <Route path="risk-disabled-users" element={<SuperRisk />} />
              <Route path="course-access-rate-limits" element={<SuperRateLimits />} />
              <Route path="shared-ip" element={<SuperSharedIp />} />
            </Route>
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </AuthProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
