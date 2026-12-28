import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, Building2, Users, BookOpen, Layers, GraduationCap, FolderKanban, FileText, Trophy, Inbox,
  Wallet, Receipt, CreditCard, Gift, Megaphone, BellRing, Settings2, Library, ShieldCheck, ScrollText, Smartphone,
  Globe2, Activity, UserX, Gauge, Store, UserCog, BarChart3, ClipboardCheck, PackageOpen, Sparkles, KeyRound, CircleDollarSign,
  Presentation, MessagesSquare, Network, AlertTriangle, MapPinned, Share2,
} from 'lucide-react';
import { AuthContext, api, auth } from './api.js';
import { bindAuth, ToastProvider, ConfirmProvider, AppShell, Loading, Button, EmptyState } from './components.jsx';
import LoginPage from './pages/LoginPage.jsx';
import {
  OrgHome, OrgAccounts, OrgClasses, OrgClassDetail, OrgBillingPackages, OrgStudentOrders, OrgRecharge,
  OrgTeacherTraining, OrgTrainingDetail, OrgPromoMaterials, OrgHackathon, OrgInbox, OrgMpNotify,
} from './pages/OrgPages.jsx';
import { OrgCourses, OrgCourseDetail, OrgCourseReader } from './pages/OrgCourses.jsx';
import { OrgWorks } from './pages/OrgWorks.jsx';
import {
  SuperDashboard, SuperOrgs, SuperOrgDetail, SuperUsers, SuperCourses, SuperCourseDetail, SuperPlaza,
  SuperTrainings, SuperTrainingDetail, SuperBilling, SuperUsage, SuperRecharge, SuperWorks, SuperHackathon,
  SuperInbox, SuperLoginLogs, SuperMp, SuperRisk, SuperRateLimits, SuperRegionWatch, SuperAdmins, SuperOrgRegionAccounts,
  SuperSharedIp, SuperConnectors, SuperAccessAnomalies,
} from './pages/PlatformPages.jsx';
import {
  SuperKnowledge, SuperMaterials, SuperPromo, SuperCreativeOrMaterials,
} from './pages/PlatformContent.jsx';

const NAV_ORG = [
  { title: '工作台', items: [{ to: '/org', label: '机构首页', icon: LayoutDashboard, end: true, matchPrefix: '/org' }] },
  {
    title: '教学管理',
    items: [
      { to: '/org/classes', label: '班级管理', icon: Users, end: false },
      { to: '/org/accounts', label: '账号管理', icon: UserCog },
      { to: '/org/courses', label: '课程中心', icon: BookOpen, end: false },
      { to: '/org/teacher-training', label: '师资培训', icon: GraduationCap, end: false },
    ],
  },
  {
    title: '作品与活动',
    items: [
      { to: '/org/works', label: '作品社区', icon: FolderKanban, end: true },
      { to: '/org/works/data', label: '作品数据', icon: BarChart3, end: true },
      { to: '/org/hackathon', label: '黑客松', icon: Trophy },
      { to: '/org/inbox', label: '阿飞提醒', icon: Inbox },
    ],
  },
  {
    title: '运营与计费',
    items: [
      { to: '/org/student-orders', label: '学员开通', icon: ClipboardCheck },
      { to: '/org/billing-packages', label: '积分套餐', icon: PackageOpen },
      { to: '/org/recharge', label: '积分充值', icon: Wallet },
      { to: '/org/promo-materials', label: '宣传物料', icon: Megaphone },
      { to: '/org/mp-notify', label: '小程序通知', icon: BellRing },
    ],
  },
];

const NAV_ADMIN = [
  { title: '总览', items: [{ to: '/admin', label: '平台概览', icon: LayoutDashboard, end: true, matchPrefix: '/admin' }] },
  {
    title: '机构与用户',
    items: [
      { to: '/admin/orgs', label: '机构管理', icon: Building2, matchPrefix: '/admin/orgs' },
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
      { to: '/admin/works', label: '作品库', icon: FolderKanban },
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
      { to: '/admin/billing', label: '计费与模型', icon: CircleDollarSign },
    ],
  },
  {
    title: '安全与访问',
    items: [
      { to: '/admin/login-logs', label: '登录日志', icon: ScrollText },
      { to: '/admin/mp-visitors', label: '微信访客', icon: Smartphone },
      { to: '/admin/wechat-mini', label: '小程序码', icon: Globe2 },
      { to: '/admin/region-watch', label: '区域预警', icon: AlertTriangle },
      { to: '/admin/course-access-anomalies', label: '访问异常', icon: Network },
      { to: '/admin/risk-disabled-users', label: '风控禁用', icon: UserX },
      { to: '/admin/course-access-rate-limits', label: '访问限流', icon: Gauge },
      { to: '/admin/shared-ip', label: '共享 IP 监测', icon: Share2 },
    ],
  },
];

function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const logout = useCallback(async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* 忽略 */ }
    auth.clear(); setUser(null);
  }, []);
  const refresh = useCallback(async () => {
    if (!auth.token) { setUser(null); setReady(true); return null; }
    try {
      const res = await api('/auth/me');
      const u = { ...res.user, org_name: res.org?.name || '', org: res.org || null };
      setUser(u); return u;
    } catch { setUser(null); return null; } finally { setReady(true); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const h = () => setUser(null);
    window.addEventListener('kaka:unauthorized', h);
    return () => window.removeEventListener('kaka:unauthorized', h);
  }, []);
  const login = useCallback(async (account, password) => {
    const res = await api('/auth/login', { method: 'POST', body: { account, password } });
    auth.set(res.token);
    const me = await api('/auth/me');
    const u = { ...me.user, org_name: me.org?.name || '', org: me.org || null };
    setUser(u); return u;
  }, []);
  const value = useMemo(() => ({ user, ready, login, logout, refresh }), [user, ready, login, logout, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
bindAuth(() => React.useContext(AuthContext));

function Guard({ role, children }) {
  const { user, ready } = React.useContext(AuthContext);
  if (!ready) return <Loading text="正在恢复登录状态…" />;
  if (!user) return <Navigate to="/login" replace />;
  if (role && user.role !== role) {
    if (user.role === 'platform_admin') return <Navigate to="/admin" replace />;
    if (user.role === 'org_admin') return <Navigate to="/org" replace />;
    return <Navigate to="/login" replace />;
  }
  return children;
}

function DesktopOnly() {
  const { user, logout } = React.useContext(AuthContext);
  return (
    <div className="center-screen">
      <div className="brand-logo" style={{ width: 54, height: 54, fontSize: 26 }}>K<i /></div>
      <h2>请使用咔咔创客桌面端登录</h2>
      <p className="muted" style={{ maxWidth: 400 }}>{user?.name}，老师与学员的创作、课堂和作品空间在桌面客户端里。管理后台仅面向机构管理员与平台管理员。</p>
      <Button variant="outline" onClick={logout}>退出登录</Button>
    </div>
  );
}

function OrgLayout() {
  const { user } = React.useContext(AuthContext);
  if (user && user.role !== 'org_admin') return <DesktopOnly />;
  return <AppShell nav={NAV_ORG}><Outlet /></AppShell>;
}
function AdminLayout() {
  const { user } = React.useContext(AuthContext);
  if (user && user.role !== 'platform_admin') return <Navigate to="/org" replace />;
  return <AppShell nav={NAV_ADMIN}><Outlet /></AppShell>;
}
// 避免额外引入：直接取 react-router 的 Outlet
import { Outlet } from 'react-router-dom';

export default function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/org" element={<Guard role="org_admin"><OrgLayout /></Guard>}>
              <Route index element={<OrgHome />} />
              <Route path="accounts" element={<OrgAccounts />} />
              <Route path="classes" element={<OrgClasses />} />
              <Route path="classes/:id" element={<OrgClassDetail />} />
              <Route path="courses" element={<OrgCourses />} />
              <Route path="courses/:id" element={<OrgCourseDetail />} />
              <Route path="courses/:id/learn" element={<OrgCourseReader mode="learn" />} />
              <Route path="library/:id" element={<OrgCourseReader mode="library" />} />
              <Route path="billing-packages" element={<OrgBillingPackages />} />
              <Route path="student-orders" element={<OrgStudentOrders />} />
              <Route path="recharge" element={<OrgRecharge />} />
              <Route path="teacher-training" element={<OrgTeacherTraining />} />
              <Route path="teacher-training/:id" element={<OrgTrainingDetail />} />
              <Route path="promo-materials" element={<OrgPromoMaterials />} />
              <Route path="works" element={<OrgWorks tab="community" />} />
              <Route path="works/data" element={<OrgWorks tab="data" />} />
              <Route path="hackathon" element={<OrgHackathon />} />
              <Route path="inbox" element={<OrgInbox />} />
              <Route path="mp-notify" element={<OrgMpNotify />} />
            </Route>
            <Route path="/admin" element={<Guard role="platform_admin"><AdminLayout /></Guard>}>
              <Route index element={<SuperDashboard />} />
              <Route path="orgs" element={<SuperOrgs />} />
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
              <Route path="hackathon" element={<SuperHackathon />} />
              <Route path="inbox" element={<SuperInbox />} />
              <Route path="mcp-connectors" element={<SuperConnectors />} />
              <Route path="usage-records" element={<SuperUsage />} />
              <Route path="recharge" element={<SuperRecharge />} />
              <Route path="billing" element={<SuperBilling />} />
              <Route path="login-logs" element={<SuperLoginLogs />} />
              <Route path="mp-visitors" element={<SuperMp mode="visitors" />} />
              <Route path="wechat-mini" element={<SuperMp mode="mini" />} />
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
