import urllib.request,gzip,ssl,re
UA='Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
ctx=ssl.create_default_context();ctx.check_hostname=False;ctx.verify_mode=ssl.CERT_NONE
def get(u):
    try:
        req=urllib.request.Request(u,headers={'User-Agent':UA})
        r=urllib.request.urlopen(req,timeout=25,context=ctx);d=r.read()
        if r.headers.get('Content-Encoding')=='gzip':
            try:d=gzip.decompress(d)
            except:pass
        return r.status,d,d.decode('utf8','ignore'),r.headers.get_all('Set-Cookie') or []
    except Exception as e: return None,b'',str(e),[]
# 登录脚本里 onLoginSuccess 写哪些 cookie、域
OUT=r'D:\aigc\xxmuhelper\_forensics_pdd'
import os
t=open(os.path.join(OUT,'login_19b6b10b20bdc70d169d.js'),'rb').read().decode('utf8','ignore')
for kw in ['PDDAccessToken','pdd_user_id','pdd_user_uin','add_cookie','\\u9876\\u53f7','\\u4e92\\u65a5','\\u662f\\u5426\\u767b\\u5f55','isLogin','session_id']:
    ms=list(re.finditer(re.escape(kw),t))
    print(f'{kw}: {len(ms)}')
# 查 W.ws / W.mQ 定义（写 cookie 的底层），看 domain
i=t.find('\\u5199\\u5165\\u767b\\u5f55\\u6001')
print('--- cookie write helper ---')
for m in list(re.finditer(r'function [A-Za-z]\\(t,e,n\\)\\{[^}]{0,200}cookie',t))[:5]:
    print(m.group(0)[:250])
# 关键：api/sigerus/auth/ticket 的响应处理 - ticketLogin 成功走 handleLoginSuccessRedirect，它调 onLoginSuccess 写 UID/UIN cookie
print('--- ticketLogin flow (already known): api/sigerus/auth/ticket add_cookie:true -> handleLoginSuccessRedirect -> onLoginSuccess -> W.ws/W.mQ 写 pdd_user_id/uin cookie ---')
