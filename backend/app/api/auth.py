from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..security import CurrentUser, create_token, current_user, hash_password, verify_password

router = APIRouter(prefix="/api/auth", tags=["auth"])


class SignupIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(default="", max_length=100)
    studio: str = Field(min_length=1, max_length=100)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


@router.post("/signup")
def signup(body: SignupIn, db: Session = Depends(get_db)):
    if not get_settings().allow_signup:
        raise HTTPException(403, "Sign-ups are closed")
    exists = db.execute(text("SELECT 1 FROM users WHERE lower(email) = lower(:e)"), {"e": body.email}).first()
    if exists:
        raise HTTPException(409, "An account with this email already exists")
    tid = db.execute(text("INSERT INTO tenants (name) VALUES (:n) RETURNING id"), {"n": body.studio}).scalar()
    uid = db.execute(text("""
        INSERT INTO users (tenant_id, email, name, password_hash) VALUES (:t, :e, :n, :p) RETURNING id
    """), {"t": tid, "e": body.email.lower(), "n": body.name, "p": hash_password(body.password)}).scalar()
    return {"token": create_token(uid, tid), "studio": body.studio, "email": body.email.lower()}


@router.post("/login")
def login(body: LoginIn, db: Session = Depends(get_db)):
    row = db.execute(text("""
        SELECT u.id, u.tenant_id, u.password_hash, u.email, t.name AS studio
        FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE lower(u.email) = lower(:e)
    """), {"e": body.email}).mappings().first()
    if not row or not verify_password(body.password, row["password_hash"]):
        raise HTTPException(401, "Wrong email or password")
    return {"token": create_token(row["id"], row["tenant_id"]), "studio": row["studio"], "email": row["email"]}


@router.get("/me")
def me(user: CurrentUser = Depends(current_user), db: Session = Depends(get_db)):
    row = db.execute(text("""
        SELECT u.email, u.name, t.name AS studio FROM users u JOIN tenants t ON t.id = u.tenant_id
        WHERE u.id = :u
    """), {"u": user.user_id}).mappings().first()
    if not row:
        raise HTTPException(401, "Account not found")
    return dict(row)
