package com.xxmu.helper;

import com.sun.net.httpserver.*;
import java.io.*;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

public final class NativeTest {
    static void eq(Object expected, Object actual) {
        if (!Objects.equals(expected, actual)) throw new AssertionError(expected + " != " + actual);
    }

    public static void main(String[] args) throws Exception {
        switch (args[0]) {
            case "events": events(); break;
            case "schedule":
                eq(false,SchedulePolicy.accept(1,false,false,false));
                eq(false,SchedulePolicy.accept(0,false,false,true));
                eq(true,SchedulePolicy.accept(0,false,true,true));
                eq(true,SchedulePolicy.accept(2,true,false,true));
                for(Object invalid:Arrays.asList(null,0,1.5,99,"3")) eq(false,SchedulePolicy.slot(invalid,14));
                break;
            case "origin": origin(); break;
            case "login": login(); break;
            case "reminders": reminders(); break;
            case "widget": widget(); break;
            case "sms": sms(); break;
            case "encoding":
                for (String charset : Arrays.asList("UTF-8", "GBK")) {
                    String body = "河医大助手";
                    eq(body, Http.decodePayloadToUtf8("200|" + new String(body.getBytes(charset), "ISO-8859-1")));
                }
                break;
            default:
                HttpServer a = server(), b = server();
                try {
                    if (args[0].equals("redirect")) redirect(a, b);
                    else if (args[0].equals("large")) {
                        a.createContext("/", x -> {
                            byte[] bytes=new byte[16384];
                            try {
                                x.sendResponseHeaders(200,16777217);
                                for(int i=0;i<1024;i++) x.getResponseBody().write(bytes);
                                x.getResponseBody().write(1);
                            } finally { x.close(); }
                        });
                        eq("ERR:ResponseTooLarge",Http.get(url(a),""));
                    }
                    else if (args[0].equals("timeout")) timeout(a);
                    else if (args[0].equals("single")) single(a, new File(args[1], "single.part"));
                    else if (args[0].equals("download")) download(a, new File(args[1], "data.part"));
                    else throw new AssertionError(args[0]);
                } finally { a.stop(0); b.stop(0); }
        }
    }

    static void events() throws Exception {
        NativeEventQueue q=new NativeEventQueue();
        long first=q.enqueue("\"__onPickupSms\"","[{\"text\":\"中\u2028文\u2029\"}]");
        eq(false,q.names().contains("text"));
        eq(true,q.take(first).contains("中\u2028文"));
        eq("",q.take(first));
        List<Thread> producers=new ArrayList<>();
        for(int i=0;i<4;i++) producers.add(new Thread(()->{
            for(int j=0;j<50;j++) q.enqueue("\"__onKdTrace\"","[\"key\",{}]");
        }));
        Set<Object> seen=new HashSet<>();
        for(Thread t:producers)t.start();
        do {
            for(Object row:(List<?>)new TestJson(q.poll()).value()) eq(true,seen.add(((Map<?,?>)row).get("seq")));
        } while(producers.stream().anyMatch(Thread::isAlive));
        for(Thread t:producers)t.join();
        for(Object row:(List<?>)new TestJson(q.poll()).value()) eq(true,seen.add(((Map<?,?>)row).get("seq")));
        eq(200,seen.size()); eq("[]",q.poll());
        for(int i=0;i<201;i++) q.enqueue("\"test\"","[]");
        eq("",q.take(202)); eq(200,((List<?>)new TestJson(q.poll()).value()).size());
    }
    static void origin() {
        eq("pinduoduo.com",OriginPolicy.business("https://m.pinduoduo.net/mdkd/package"));
        eq("",OriginPolicy.business("https://evil.pinduoduo.net/"));
        for(String path:Arrays.asList("/v1/photo?k=p123","/image.jpg","/a.woff2"))
            eq(true,OriginPolicy.isAllowedExternalSubresource("https://example.org"+path,"GET"));
        for(String path:Arrays.asList("/evil.js?x=.png","/a.css","/a.html"))
            eq(false,OriginPolicy.isAllowedExternalSubresource("https://example.org"+path,"GET"));
        eq(false,OriginPolicy.isAllowedExternalSubresource("http://example.org/a.jpg","GET"));
        eq(false,OriginPolicy.isAllowedExternalSubresource("https://example.org/a.jpg","POST"));
        String a = "https://JW.xxmu.edu.cn:443/", b = "https://hamu.edu.cn";
        eq("https://jw.xxmu.edu.cn", OriginPolicy.origin(a));
        for (String bad : Arrays.asList("file:///a", "https://me:pw@xxmu.edu.cn", "https://xxmu.edu.cn.evil.com", "https://fakexxmu.edu.cn"))
            eq(false, OriginPolicy.isSchoolDomain(bad));
        eq(true, OriginPolicy.isSchoolDomain(b));
        eq(true, OriginPolicy.isCookieAllowedForTarget("jw.xxmu.edu.cn", a));
        eq(false, OriginPolicy.isCookieAllowedForTarget(a, b));
        eq(false, OriginPolicy.isCookieAllowedForTarget("hamu.edu.cn", "http://hamu.edu.cn"));
        eq(OriginPolicy.Redirect.BLOCK, OriginPolicy.redirectPolicy(a, b, "POST", true, 307));
        eq(OriginPolicy.Redirect.BLOCK, OriginPolicy.redirectPolicy(a, "http://jw.xxmu.edu.cn", "GET", false));
        eq(OriginPolicy.Redirect.DROP_HEADERS, OriginPolicy.redirectPolicy(a, b, "GET", false));
    }

    static void login() {
        eq("",LoginJudge.probe("0",true,false,false));
        eq("",LoginJudge.probe("",false,true,false));
        assert !LoginJudge.probe("0",false,false,false).isEmpty();
        assert LoginJudge.probe("80005",true,true,false).contains("重新登录");
        assert LoginJudge.probe("40000",false,false,false).contains("参数");
        assert LoginJudge.probe("50000",false,false,false).contains("服务器");
        assert LoginJudge.probe("",false,false,true).contains("超时");
        eq("cancelled", LoginJudge.status(false, true, "123"));
        eq("unverified", LoginJudge.status(true, false, "123"));
        eq(false, LoginJudge.successful("unverified"));
        eq(false, LoginJudge.successful(null));
        eq("SESSION_OK", LoginJudge.status(true, true, ""));
        eq("", LoginJudge.account("<input value='12345678'><script>学号:12345678</script>"));
        String account = LoginJudge.account("<b>学号：</b>12345678901");
        eq("12345678901", account);
        eq("ACCOUNT_CONFIRMED", LoginJudge.status(true, true, account));
    }

    static void reminders() {
        Map<String,String> old = new LinkedHashMap<>(), plan = new LinkedHashMap<>();
        old.put("a", "one"); old.put("b", "two"); old.put("c", "three");
        plan.put("a", "one"); plan.put("b", "later"); plan.put("d", "four");
        ReminderDiffEngine diff = new ReminderDiffEngine(old, plan, false);
        eq(Collections.singleton("a"), diff.toKeep);
        List<String> log = new ArrayList<>();
        eq(Arrays.asList("b"), diff.apply(old, plan, id -> log.add("prepare"), id -> {
            log.add(id);
            if (id.equals("b")) throw new SecurityException();
        }, id -> log.add("-" + id)));
        eq(Arrays.asList("prepare", "b", "d"), log);
        eq("two", old.get("b")); eq("four", old.get("d")); eq("three", old.get("c"));
        for (int n : new int[]{200,201,400,401,500,501}) {
            Map<String,Integer> m = new LinkedHashMap<>();
            for (int i=n;i>0;i--) m.put(""+i,i);
            eq(Math.max(0,n-500), ReminderDiffEngine.cap(m,Integer::compare));
            eq(Math.min(n,500),m.size()); eq(true,m.containsKey("1"));
        }
        eq("class", ReminderDiffEngine.kind("course")); eq("hw",ReminderDiffEngine.kind("work"));
        eq("learn", ReminderDiffEngine.tab("me","todo")); eq("kb", ReminderDiffEngine.tab("evil","course"));
        Map<String,String> disk = new HashMap<>();
        try {
            new ReminderDiffEngine(old,plan,true).apply(old,plan,id->disk.putAll(plan),id->{throw new Error("kill");},id->{});
            throw new AssertionError();
        } catch (Error killed) { eq("kill",killed.getMessage()); }
        eq(plan.keySet(),new ReminderDiffEngine(old,disk,true).toAddOrUpdate);
        eq(old.keySet(), new ReminderDiffEngine(old, Collections.emptyMap(), false).toCancel);
        eq(plan.keySet(), new ReminderDiffEngine(old, plan, true).toAddOrUpdate);
    }

    static void widget() {
        Map<String,Object> legacy=new HashMap<>(); legacy.put("type","stop");
        String scope=WidgetOps.bindLegacy(Arrays.asList(legacy),"20990000001","A","20990000001","");
        eq(false,legacy.containsKey("needsConfirm"));
        WidgetOps.bindLegacy(Arrays.asList(legacy),"20990000001","B","20990000001",scope);
        eq(true,legacy.get("needsConfirm"));
        WidgetOps.Course c = WidgetOps.make("课程", "A", 2, new int[]{1,2}, new int[]{1,2});
        for (String op : Arrays.asList("stop", "move")) {
            List<String> args = Arrays.asList("v","2","op",op,"name","课程","weeks","2","periods","1","to.day","4","to.weeks","2","to.periods","1");
            List<WidgetOps.Course> result = WidgetOps.apply(Arrays.asList(c), Arrays.asList(args));
            List<String> slots = new ArrayList<>();
            for (WidgetOps.Course row : result) for (int w : row.weeks) for (int p : row.periods) slots.add("" + w + row.day + p);
            Collections.sort(slots);
            eq(op.equals("move") ? Arrays.asList("121","122","222","241") : Arrays.asList("121","122","222"), slots);
        }
        try {
            WidgetOps.apply(Arrays.asList(c), Arrays.asList(Arrays.asList("v","2","weeks","99","type","holiday")));
            throw new AssertionError();
        } catch (IllegalArgumentException expected) { assert expected.getMessage().contains("99"); }
        eq(0, WidgetClock.week(-1)); eq(1, WidgetClock.week(0));
        eq(WidgetClock.DONE, WidgetClock.stateOf(new int[]{0,480}, new int[]{0,525}, 1, 1, 525));
        eq(2, WidgetClock.window(new int[]{0,10,20,30,40,50,60}, new int[]{1,2,3,4,5,6}, 50, 4));
    }

    static void sms() {
        eq("", PickupSmsParser.codeOf("快递尾号9487已到驿站，请取件"));
        PickupSmsParser.Row row = PickupSmsParser.parse("【菜鸟驿站】快递尾号9487，取件码：7-2-3312，请及时取件", 42);
        eq("7-2-3312", row.code); eq("9487", row.waybillTail); eq(42L, row.timeMs);
    }

    static HttpServer server() throws IOException {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.start();
        return s;
    }
    static String url(HttpServer s) { return "http://127.0.0.1:" + s.getAddress().getPort(); }
    static void jump(HttpExchange x, String to, int code) throws IOException {
        x.getResponseHeaders().set("Location", to);
        x.sendResponseHeaders(code, -1);
        x.close();
    }
    static void redirect(HttpServer a, HttpServer b) {
        AtomicBoolean seen = new AtomicBoolean();
        a.createContext("/start", x -> {
            seen.set("a=1".equals(x.getRequestHeaders().getFirst("Cookie")) && x.getRequestHeaders().containsKey("X-Admin-Key"));
            jump(x, url(b), 302);
        });
        b.createContext("/", x -> {
            Headers h = x.getRequestHeaders();
            String s = h.getFirst("Cookie") + ":" + h.getFirst("X-Admin-Key") + ":" + h.getFirst("Authorization")
                    + ":" + h.getFirst("X-Token") + ":" + h.getFirst("Referer");
            x.sendResponseHeaders(200, s.length());
            x.getResponseBody().write(s.getBytes("UTF-8")); x.close();
        });
        String result = Http.request(url(a)+"/start", "GET", null, null, url(a), "X-Admin-Key: one\nAuthorization: two\nX-Token: three",
                target -> target.startsWith(url(a)) ? "a=1" : "b=2", 3000, new Http.Call());
        eq("200|b=2:null:null:null:null", result); eq(true, seen.get());
        eq("200|null:null:null:null:null", Http.get(url(a)+"/start", "a=1"));
        a.createContext("/loop", x -> jump(x, "/loop", 302));
        assert Http.get(url(a)+"/loop", "").startsWith("ERR:TooManyRedirects");
        a.createContext("/post", x -> jump(x, url(b), 307));
        eq("ERR:CrossOriginRedirectBlocked", Http.request(url(a)+"/post", "POST", "data", "", "", "", ""));
    }
    static void timeout(HttpServer a) throws Exception {
        Http.Call queued=new Http.Call();
        Thread.sleep(30);
        eq("ERR:SocketTimeoutException",Http.request(url(a),"GET",null,null,null,null,null,10,queued));
        a.createContext("/", x -> {
            try { Thread.sleep(180); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            jump(x, "/", 302);
        });
        long start = System.nanoTime();
        eq("ERR:SocketTimeoutException", Http.request(url(a), "GET", null, null, null, null, null, 400, new Http.Call()));
        assert (System.nanoTime() - start) / 1000000 < 900;
    }
    static void single(HttpServer a, File dst) throws Exception {
        byte[] data = new byte[200000]; new Random(13).nextBytes(data);
        a.createContext("/", x -> {
            try {
                x.sendResponseHeaders(200, data.length);
                x.getResponseBody().write(data, 0, x.getRequestURI().getPath().equals("/short") ? 500 : data.length);
            } finally { x.close(); }
        });
        eq((long)data.length, Http.downloadToFile(url(a), dst));
        eq(true, Arrays.equals(data, Files.readAllBytes(dst.toPath())));
        try { Http.downloadToFile(url(a)+"/short", dst); throw new AssertionError(); }
        catch (IOException expected) { eq(500L, dst.length()); }
        Http.Call call = new Http.Call();
        try { Http.downloadToFile(url(a), dst, (done, total) -> call.cancel(), call); throw new AssertionError(); }
        catch (InterruptedIOException expected) { eq("Cancelled", expected.getMessage()); }
        eq(false, call.isActive());
        assert dst.length() < data.length;
    }

    static void download(HttpServer a, File dst) throws Exception {
        byte[] data = new byte[320000]; new Random(42).nextBytes(data);
        AtomicBoolean resumed = new AtomicBoolean();
        a.createContext("/", x -> {
            String[] range = x.getRequestHeaders().getFirst("Range").substring(6).split("-");
            int first = Integer.parseInt(range[0]), last = Integer.parseInt(range[1]);
            boolean bad = x.getRequestURI().getPath().equals("/bad") && last > 0;
            x.getResponseHeaders().set("Content-Range", "bytes " + (bad ? first+1 : first) + "-" + last + "/" + data.length);
            if (first == 4000) resumed.set(true);
            int length = first == 0 && last > 0 ? 4000 : last - first + 1;
            x.sendResponseHeaders(206, length);
            x.getResponseBody().write(data, first, length); x.close();
        });
        eq((long)data.length, Http.downloadToFile(url(a), dst));
        eq(true, resumed.get()); eq(true, Arrays.equals(data, Files.readAllBytes(dst.toPath())));
        try { Http.downloadToFile(url(a)+"/bad", dst); throw new AssertionError(); }
        catch (IOException expected) { eq("分段范围不符", expected.getMessage()); }
    }
}
