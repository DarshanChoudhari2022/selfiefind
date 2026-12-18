"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { friendly, sb } from "@/lib/supabase";
import TopBar from "./TopBar";

export default function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [form, setForm] = useState({ email: "", password: "", studio: "" });
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(""); setInfo(""); setBusy(true);
    try {
      if (mode === "signup") {
        const { data, error } = await sb().auth.signUp({
          email: form.email, password: form.password,
          options: { data: { studio: form.studio.trim() }, emailRedirectTo: `${window.location.origin}/dashboard` },
        });
        if (error) throw error;
        if (!data.session) {
          setInfo("Account created. Please open the confirmation email we sent you, then log in.");
          return;
        }
      } else {
        const { error } = await sb().auth.signInWithPassword({ email: form.email, password: form.password });
        if (error) throw error;
      }
      router.push("/dashboard");
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <TopBar />
      <main className="narrow" style={{ marginTop: "2rem" }}>
        <form className="card stack" onSubmit={submit}>
          <h1>{mode === "signup" ? "Create your studio account" : "Log in"}</h1>
          {mode === "signup" && (
            <div><label>Studio name</label>
              <input type="text" required value={form.studio} onChange={(e) => setForm({ ...form, studio: e.target.value })} placeholder="Raj Studio" /></div>
          )}
          <div><label>Email</label>
            <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
          <div><label>Password</label>
            <input type="password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
          {err && <div className="alert err">{err}</div>}
          {info && <div className="alert ok">{info}</div>}
          <button className="btn block" disabled={busy}>{busy ? "Please wait..." : mode === "signup" ? "Create account" : "Log in"}</button>
          <p className="small muted center">
            {mode === "signup" ? <>Already have an account? <Link href="/login">Log in</Link></> : <>New here? <Link href="/signup">Create an account</Link></>}
          </p>
        </form>
      </main>
    </>
  );
}
