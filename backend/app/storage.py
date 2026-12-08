"""Object storage for directly uploaded photos (Drive photos are never copied)."""
import os
import shutil
from functools import lru_cache
from pathlib import Path

from .config import get_settings


class Storage:
    enabled = True

    def put(self, key: str, data: bytes, content_type: str = "image/jpeg") -> None: ...
    def get(self, key: str) -> bytes: ...
    def url(self, key: str) -> str: ...
    def delete_prefix(self, prefix: str) -> None: ...


class NoStorage(Storage):
    enabled = False

    def put(self, key, data, content_type="image/jpeg"):
        raise RuntimeError("Uploads are disabled: set STORAGE_BACKEND to local or s3")

    def get(self, key):
        raise RuntimeError("Storage disabled")

    def url(self, key):
        return ""

    def delete_prefix(self, prefix):
        pass


class LocalStorage(Storage):
    def __init__(self, root: str, public_url: str):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.public_url = public_url.rstrip("/")

    def _path(self, key: str) -> Path:
        p = (self.root / key).resolve()
        if not str(p).startswith(str(self.root.resolve())):
            raise ValueError("bad key")
        return p

    def put(self, key, data, content_type="image/jpeg"):
        p = self._path(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(p.suffix + ".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, p)

    def get(self, key):
        return self._path(key).read_bytes()

    def url(self, key):
        # Keys contain random tokens, so the URL itself is the capability.
        return f"{self.public_url}/media/{key}"

    def delete_prefix(self, prefix):
        shutil.rmtree(self._path(prefix), ignore_errors=True)


class S3Storage(Storage):
    def __init__(self, s):
        import boto3

        self.bucket = s.s3_bucket
        self.public_base = s.s3_public_base_url.rstrip("/")
        self.client = boto3.client(
            "s3",
            endpoint_url=s.s3_endpoint_url or None,
            region_name=s.s3_region,
            aws_access_key_id=s.s3_access_key_id or None,
            aws_secret_access_key=s.s3_secret_access_key or None,
        )

    def put(self, key, data, content_type="image/jpeg"):
        self.client.put_object(
            Bucket=self.bucket, Key=key, Body=data, ContentType=content_type,
            CacheControl="public, max-age=31536000, immutable",
        )

    def get(self, key):
        return self.client.get_object(Bucket=self.bucket, Key=key)["Body"].read()

    def url(self, key):
        if self.public_base:
            return f"{self.public_base}/{key}"
        return self.client.generate_presigned_url(
            "get_object", Params={"Bucket": self.bucket, "Key": key}, ExpiresIn=24 * 3600
        )

    def delete_prefix(self, prefix):
        paginator = self.client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self.bucket, Prefix=prefix):
            keys = [{"Key": o["Key"]} for o in page.get("Contents", [])]
            for i in range(0, len(keys), 1000):
                self.client.delete_objects(Bucket=self.bucket, Delete={"Objects": keys[i:i + 1000]})


@lru_cache
def get_storage() -> Storage:
    s = get_settings()
    if s.storage_backend == "local":
        return LocalStorage(s.media_root, s.public_url)
    if s.storage_backend == "s3":
        return S3Storage(s)
    return NoStorage()
