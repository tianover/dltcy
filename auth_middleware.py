"""
JWT认证中间件
环境变量：
    JWT_ENABLED: true=开启认证, false=禁用认证（默认）
    JWT_SECRET: JWT加密密钥
"""

from fastapi import HTTPException, Request, Depends
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
import jwt
import os
from datetime import datetime, timedelta
from functools import lru_cache

# HTTP Bearer 认证（auto_error=False 避免未认证时自动抛出异常）
security = HTTPBearer(auto_error=False)


@lru_cache()
def get_auth_config():
    """获取认证配置（缓存）"""
    return {
        "secret": os.getenv("JWT_SECRET", "your-secret-key-change-in-production"),
        "enabled": os.getenv("JWT_ENABLED", "false").lower() == "true",
        "algorithm": "HS256",
    }


async def verify_token(request: Request) -> dict:
    """
    验证JWT Token
    - 认证禁用时返回匿名用户
    - 认证启用但无token时抛出401
    """
    config = get_auth_config()

    # 禁用认证时返回匿名用户
    if not config["enabled"]:
        return {"user": "anonymous"}

    # 获取Authorization头
    auth_header = request.headers.get("Authorization")

    # 认证启用但无token
    if not auth_header or not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="缺少认证Token")

    token = auth_header.split(" ")[1]

    try:
        payload = jwt.decode(token, config["secret"], algorithms=[config["algorithm"]])
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token已过期")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="无效的Token")


def create_token(data: dict, expires_hours: int = 24) -> str:
    """创建JWT Token"""
    config = get_auth_config()
    payload = {
        **data,
        "exp": datetime.utcnow() + timedelta(hours=expires_hours)
    }
    return jwt.encode(payload, config["secret"], algorithm=config["algorithm"])


async def get_current_user(token_data: dict = Depends(verify_token)) -> dict:
    """获取当前用户依赖"""
    return token_data
