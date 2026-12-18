import Link from "next/link";
import TopBar from "@/components/TopBar";

export default function Home() {
  return (
    <>
      <TopBar />
      <main className="container">
        <section className="hero">
          <h1>Guests find their photos with one selfie.</h1>
          <p className="muted" style={{ fontSize: "1.15rem", maxWidth: 640 }}>
            Paste your Google Drive folder link. Your laptop scans every face for free, you get a QR code for the venue,
            and each guest sees only the photos they are in. No photo is copied or re-uploaded.
          </p>
          <div className="row" style={{ marginTop: "1.5rem" }}>
            <Link className="btn big" href="/signup">Create your first event</Link>
            <Link className="btn big secondary" href="/login">Log in</Link>
          </div>
        </section>
        <div className="grid-cards">
          <div className="card"><h3>1. Paste a Drive link</h3><p className="muted">Share the folder as "Anyone with the link". No re-uploading.</p></div>
          <div className="card"><h3>2. Print the QR</h3><p className="muted">A poster and table card are ready to print as soon as you create the event.</p></div>
          <div className="card"><h3>3. Guests take a selfie</h3><p className="muted">No app install. Results in seconds, with download and WhatsApp share.</p></div>
        </div>
        <p className="muted small center" style={{ marginTop: "3rem" }}>
          Guests give consent before the camera opens. Selfies never leave the guest's phone.
        </p>
      </main>
    </>
  );
}
