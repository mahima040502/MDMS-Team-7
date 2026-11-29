import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./shared/layout/AppLayout";
const Login = lazy(()=>import("./pages/Login"));
const Forgot = lazy(()=>import("./pages/Forgot"));
const Reset = lazy(()=>import("./pages/Reset"));
const Dashboard = lazy(()=>import("./pages/Dashboard"));
const GenericPage = lazy(()=>import("./pages/GenericPage"));
const DetailPage = lazy(()=>import("./pages/DetailPage"));
const Profile = lazy(()=>import("./pages/Profile"));
const Utility = lazy(()=>import("./pages/Utility"));
function Loading(){ return <div className="loading">Loading MDMS…</div>; }
export default function App(){
  return <Suspense fallback={<Loading/>}><Routes>
    <Route path="/" element={<Navigate to="/login" replace/>}/>
    <Route path="/login" element={<Login/>}/>
    <Route path="/forgot-password" element={<Forgot/>}/>
    <Route path="/reset-password/:token" element={<Reset/>}/>
    <Route element={<Layout/>}>
      <Route path="/user/dashboard" element={<Dashboard role="user"/>}/>
      <Route path="/zone/dashboard" element={<Dashboard role="zone"/>}/>
      <Route path="/enterprise/dashboard" element={<Dashboard role="enterprise"/>}/>
      <Route path="/profile" element={<Profile/>}/>
      <Route path="/user/bills/:billId" element={<DetailPage kind="bill"/>}/>
      <Route path="/zone/meters/:meterId" element={<DetailPage kind="meter"/>}/>
      <Route path="/enterprise/zones/:zoneId" element={<DetailPage kind="zone"/>}/>
      <Route path="/maintenance" element={<Utility title="Under maintenance" description="This service is temporarily unavailable."/>}/>
      <Route path="/access-denied" element={<Utility title="Access denied" description="You do not have permission to view this page."/>}/>
      <Route path="/:role/*" element={<GenericPage/>}/>
    </Route>
    <Route path="*" element={<Utility title="404 — Page not found" description="The page you are looking for does not exist."/>}/>
  </Routes></Suspense>;
}
