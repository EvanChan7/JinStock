#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <sys/socket.h>
#import <netinet/in.h>
#import <arpa/inet.h>
#import <unistd.h>
#import <errno.h>

/* ============================================================
   金姐打板选股器 · macOS 原生版
   WKWebView + 内嵌 HTTP 服务（承接存档 API）+ jsonl 落盘
   ============================================================ */

static NSString *const kAppName   = @"金姐打板选股器";
static NSString *gBaseDir;   // ~/Library/Application Support/金姐打板选股器
static NSString *gArchivesDir;
static int       gPort = 51866;
static dispatch_queue_t gFileQ;   // 串行队列保护存档文件读写
static BOOL      gHaveState = NO; // 今日是否已收到行情快照

#pragma mark - 目录

static void ensureDirs(void){
    NSArray *paths = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES);
    gBaseDir = [paths.firstObject stringByAppendingPathComponent:kAppName];
    gArchivesDir = [gBaseDir stringByAppendingPathComponent:@"archives"];
    [[NSFileManager defaultManager] createDirectoryAtPath:gArchivesDir withIntermediateDirectories:YES attributes:nil error:nil];
}

#pragma mark - 交易日历（本地推算 + 2026 节假日表）

static NSSet *holidaySet(void){
    static NSSet *set; static dispatch_once_t once;
    dispatch_once(&once, ^{
        // 2026 年 A 股主要休市日（含周末以外的法定节假日）
        NSArray *days = @[
            @"2026-01-01",@"2026-01-02",
            @"2026-02-16",@"2026-02-17",@"2026-02-18",@"2026-02-19",@"2026-02-20",@"2026-02-23",
            @"2026-04-06",
            @"2026-05-01",@"2026-05-04",@"2026-05-05",
            @"2026-06-19",
            @"2026-09-25",
            @"2026-10-01",@"2026-10-02",@"2026-10-05",@"2026-10-06",@"2026-10-07",@"2026-10-08"
        ];
        set = [NSSet setWithArray:days];
    });
    return set;
}

// 返回北京时间组件
static NSDateComponents *bjComponents(void){
    NSCalendar *cal = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
    cal.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:8*3600];
    return [cal components:NSCalendarUnitYear|NSCalendarUnitMonth|NSCalendarUnitDay|NSCalendarUnitWeekday|NSCalendarUnitHour|NSCalendarUnitMinute|NSCalendarUnitSecond fromDate:[NSDate date]];
}

static NSString *pad2(NSInteger n){ return [NSString stringWithFormat:@"%02ld",(long)n]; }
static NSString *dateStrFromComp(NSDateComponents *c){ return [NSString stringWithFormat:@"%04ld-%@-%@",(long)c.year,pad2(c.month),pad2(c.day)]; }

static BOOL isTradingDay(NSDateComponents *c){
    if(c.weekday==1||c.weekday==7) return NO;
    return ![holidaySet() containsObject:dateStrFromComp(c)];
}

// 会话状态
static NSDictionary *sessionInfo(void){
    NSDateComponents *c = bjComponents();
    NSInteger m = c.hour*60+c.minute;
    BOOL trading = isTradingDay(c);
    NSString *session;
    if(!trading) session=@"休市";
    else if(m<9*60+15) session=@"盘前";
    else if(m<9*60+25) session=@"集合竞价";
    else if(m<9*60+30) session=@"竞价结束";
    else if(m<=11*60+30) session=@"交易中";
    else if(m<13*60) session=@"午间休市";
    else if(m<15*60) session=@"交易中";
    else session=@"已收盘";
    BOOL inSession = trading && ((m>=9*60+15&&m<=11*60+30)||(m>=13*60&&m<=15*60+5));
    return @{@"trading":@(trading),@"inSession":@(inSession),@"session":session,
             @"date":dateStrFromComp(c),@"minuteOfDay":@(m)};
}

#pragma mark - jsonl 存档读写

static NSString *archivePath(NSString *date){
    return [gArchivesDir stringByAppendingPathComponent:[date stringByAppendingString:@".jsonl"]];
}

static NSMutableArray *loadLines(NSString *date){
    NSMutableArray *out=[NSMutableArray array];
    NSString *p=archivePath(date);
    NSData *d=[NSData dataWithContentsOfFile:p];
    if(!d) return out;
    NSString *s=[[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
    [s enumerateLinesUsingBlock:^(NSString *line, BOOL *stop){
        if(line.length<2) return;
        NSError *e=nil;
        id obj=[NSJSONSerialization JSONObjectWithData:[line dataUsingEncoding:NSUTF8StringEncoding] options:0 error:&e];
        if([obj isKindOfClass:[NSDictionary class]]) [out addObject:obj];
    }];
    return out;
}

static void saveLines(NSString *date, NSMutableArray *lines){
    NSMutableString *s=[NSMutableString string];
    for(NSDictionary *o in lines){
        NSError *e=nil;
        NSData *jd=[NSJSONSerialization dataWithJSONObject:o options:0 error:&e];
        if(jd) { [s appendString:[[NSString alloc] initWithData:jd encoding:NSUTF8StringEncoding]]; [s appendString:@"\n"]; }
    }
    [s writeToFile:archivePath(date) atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

// 写入一条快照；同一 minute 覆盖为最新。返回 minute。
static NSString *saveSnapshot(NSDictionary *snapshot, BOOL manual){
    __block NSString *result=nil;
    dispatch_sync(gFileQ, ^{
        NSString *date = snapshot[@"date"] ?: dateStrFromComp(bjComponents());
        NSString *time = snapshot[@"time"] ?: @"";
        NSString *minute = [NSString stringWithFormat:@"%@ %@", date, [time length]>=5?[time substringToIndex:5]:@"00:00"];
        NSMutableDictionary *rec=[snapshot mutableCopy];
        rec[@"minute"]=minute;
        rec[@"manual"]=@(manual);
        // archivedAt = 北京时间 HH:MM:SS
        NSDateComponents *c=bjComponents();
        rec[@"archivedAt"]=[NSString stringWithFormat:@"%@:%@:%@",pad2(c.hour),pad2(c.minute),pad2(c.second)];
        NSMutableArray *lines=loadLines(date);
        NSInteger replaceIdx=-1;
        for(NSInteger i=0;i<lines.count;i++){
            if([lines[i][@"minute"] isEqualToString:minute]){replaceIdx=i;break;}
        }
        if(replaceIdx>=0) [lines replaceObjectAtIndex:replaceIdx withObject:rec];
        else [lines addObject:rec];
        saveLines(date,lines);
        gHaveState=YES;
        result=minute;
    });
    return result;
}

#pragma mark - status

static NSDictionary *computeStatus(void){
    __block NSDictionary *result=nil;
    dispatch_sync(gFileQ, ^{
        NSDictionary *si=sessionInfo();
        NSString *date=si[@"date"];
        NSMutableArray *lines=loadLines(date);
        NSInteger manual=0;
        NSString *lastMinute=nil;
        for(NSDictionary *o in lines){
            if([o[@"manual"] boolValue]) manual++;
            NSString *mn=o[@"minute"];
            if(!lastMinute || (mn && [mn compare:lastMinute]==NSOrderedDescending)) lastMinute=mn;
        }
        NSString *localUrl=[NSString stringWithFormat:@"http://127.0.0.1:%d/",gPort];
        result=@{
            @"session":si[@"session"],
            @"tradingDay":si[@"trading"],
            @"inSession":si[@"inSession"],
            @"haveState":@(gHaveState||lines.count>0),
            @"date":date,
            @"todayCount":@(lines.count),
            @"todayManual":@(manual),
            @"lastMinute":lastMinute?:@"",
            @"dir":gArchivesDir,
            @"localUrl":localUrl,
            @"accessUrls":@[localUrl],
            @"calendar":@"local"
        };
    });
    return result;
}

#pragma mark - 存档浏览数据

static NSArray *dayItems(NSString *date){
    __block NSArray *result=nil;
    dispatch_sync(gFileQ, ^{
        NSMutableArray *lines=loadLines(date);
        NSMutableArray *out=[NSMutableArray array];
        for(NSDictionary *o in lines){
            NSArray *stocks=o[@"stocks"]?:@[];
            // top = 分数最高的 1 只
            NSDictionary *best=nil;
            for(NSDictionary *s in stocks){
                if(!best || [s[@"score"] integerValue]>[best[@"score"] integerValue]) best=s;
            }
            NSDictionary *top=best?@{@"name":best[@"name"]?:@"",@"total":best[@"score"]?:@0}:nil;
            [out addObject:@{
                @"minute":o[@"minute"]?:@"",
                @"modeName":o[@"modeName"]?:o[@"mode"]?:@"",
                @"mode":o[@"mode"]?:@"",
                @"manual":o[@"manual"]?:@NO,
                @"temp":o[@"temp"]?:@{},
                @"count":@(stocks.count),
                @"top":top?:@{}
            }];
        }
        [out sortUsingComparator:^NSComparisonResult(NSDictionary *a,NSDictionary *b){
            return [a[@"minute"] compare:b[@"minute"]];
        }];
        result=out;
    });
    return result;
}

static NSArray *archiveDays(void){
    __block NSArray *result=nil;
    dispatch_sync(gFileQ, ^{
        NSMutableArray *out=[NSMutableArray array];
        NSArray *files=[[NSFileManager defaultManager] contentsOfDirectoryAtPath:gArchivesDir error:nil];
        for(NSString *f in files){
            if(![[f pathExtension] isEqualToString:@"jsonl"]) continue;
            NSString *date=[f stringByDeletingPathExtension];
            NSMutableArray *lines=loadLines(date);
            NSString *last=nil;
            for(NSDictionary *o in lines){ NSString *mn=o[@"minute"]; if(!last||(mn&&[mn compare:last]==NSOrderedDescending)) last=mn; }
            [out addObject:@{@"date":date,@"count":@(lines.count),@"last":last?:@""}];
        }
        [out sortUsingComparator:^NSComparisonResult(NSDictionary *a,NSDictionary *b){
            return [b[@"date"] compare:a[@"date"]];
        }];
        result=out;
    });
    return result;
}

static NSDictionary *snapshotFor(NSString *date, NSString *minute){
    __block NSDictionary *result=@{};
    dispatch_sync(gFileQ, ^{
        NSMutableArray *lines=loadLines(date);
        for(NSDictionary *o in lines){
            if([o[@"minute"] isEqualToString:minute]){ result=o; break; }
        }
    });
    return result;
}

#pragma mark - CSV 导出

static NSString *csvCell(id v){
    if(v==nil) return @"";
    NSString *s=[v isKindOfClass:[NSString class]]?v:[v description];
    if([s rangeOfString:@"[\",\n\r]"].location!=NSNotFound){
        s=[s stringByReplacingOccurrencesOfString:@"\"" withString:@"\"\""];
        return [NSString stringWithFormat:@"\"%@\"",s];
    }
    return s;
}

static NSData *exportCSV(NSString *date){
    __block NSData *result=nil;
    dispatch_sync(gFileQ, ^{
        NSMutableArray *lines=loadLines(date);
        NSMutableArray *rows=[NSMutableArray array];
        [rows addObject:@[@"时间",@"存档方式",@"模式",@"温度",@"温度级别",@"代码",@"名称",@"评分",@"等级",@"买入",@"现价",@"竞价",@"涨幅",@"量比",@"换手",@"行业",@"买点",@"止损",@"止盈一",@"止盈二"]];
        for(NSDictionary *o in lines){
            NSDictionary *t=o[@"temp"]?:@{};
            NSArray *stocks=o[@"stocks"]?:@[];
            NSString *way=[o[@"manual"] boolValue]?@"手动":@"自动";
            if(stocks.count==0){
                [rows addObject:@[o[@"minute"]?:@"",way,o[@"modeName"]?:@"",t[@"temp"]?:@"",t[@"level"]?:@"",@"",@"",@"",@"",@"",@"",@"",@"",@"",@"",@"",@"",@"",@"",@""]];
                continue;
            }
            for(NSDictionary *s in stocks){
                NSDictionary *a=s[@"adv"]?:@{};
                [rows addObject:@[
                    o[@"minute"]?:@"", way, o[@"modeName"]?:@"", t[@"temp"]?:@"", t[@"level"]?:@"",
                    s[@"code"]?:@"", s[@"name"]?:@"", s[@"score"]?:@"", s[@"level"]?:@"", s[@"buyLabel"]?:s[@"buy"]?:@"",
                    s[@"price"]?:@"", s[@"bid"]?:@"", s[@"chg"]?:@"", s[@"vr"]?:@"", s[@"turn"]?:@"", s[@"ind"]?:@"",
                    a[@"buy"]?:@"", a[@"stop"]?:@"", a[@"tp1"]?:@"", a[@"tp2"]?:@""
                ]];
            }
        }
        NSMutableString *csv=[NSMutableString string];
        for(NSArray *r in rows){
            NSMutableArray *cells=[NSMutableArray array];
            for(id v in r) [cells addObject:csvCell(v)];
            [csv appendString:[cells componentsJoinedByString:@","]];
            [csv appendString:@"\r\n"];
        }
        NSMutableData *out=[NSMutableData data];
        unsigned char bom[]={0xEF,0xBB,0xBF};
        [out appendBytes:bom length:3];
        [out appendData:[csv dataUsingEncoding:NSUTF8StringEncoding]];
        result=out;
    });
    return result;
}

#pragma mark - HTTP 工具

static NSString *urlDecode(NSString *s){
    return [s stringByRemovingPercentEncoding]?:s;
}

static NSDictionary *queryParams(NSString *q){
    NSMutableDictionary *d=[NSMutableDictionary dictionary];
    for(NSString *pair in [q componentsSeparatedByString:@"&"]){
        NSRange eq=[pair rangeOfString:@"="];
        if(eq.location==NSNotFound) continue;
        NSString *k=[pair substringToIndex:eq.location];
        NSString *v=[pair substringFromIndex:eq.location+1];
        d[k]=urlDecode(v);
    }
    return d;
}

static void sendResponse(int fd, NSString *status, NSString *contentType, NSData *body){
    NSString *header=[NSString stringWithFormat:@"HTTP/1.1 %@\r\nContent-Type: %@; charset=utf-8\r\nContent-Length: %lu\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                      status,contentType,(unsigned long)body.length];
    NSData *hd=[header dataUsingEncoding:NSUTF8StringEncoding];
    send(fd,hd.bytes,(size_t)hd.length,0);
    if(body.length) send(fd,body.bytes,(size_t)body.length,0);
}

static NSData *jsonBody(id obj){
    NSError *e=nil;
    NSData *d=[NSJSONSerialization dataWithJSONObject:obj options:0 error:&e];
    return d?:[NSData data];
}

static NSData *htmlData(void){
    NSString *p=[[NSBundle mainBundle] pathForResource:@"index" ofType:@"html"];
    if(!p) p=[[NSBundle mainBundle] pathForResource:@"index.html" ofType:nil];
    if(p) return [NSData dataWithContentsOfFile:p];
    return [@"<h1>页面资源缺失</h1>" dataUsingEncoding:NSUTF8StringEncoding];
}

#pragma mark - 请求路由

static NSData *routeRequest(NSString *method, NSString *path, NSDictionary *query, NSData *body, NSString **outCT, NSString **outStatus){
    *outCT=@"application/json"; *outStatus=@"200 OK";
    NSString *p=urlDecode(path);

    // 静态页面
    if([p isEqualToString:@"/"]||[p isEqualToString:@"/index.html"]||[p hasPrefix:@"/金姐"]){
        *outCT=@"text/html"; return htmlData();
    }
    if([p isEqualToString:@"/favicon.ico"]) return [NSData data];

    if([p isEqualToString:@"/api/status"]){
        return jsonBody(computeStatus());
    }
    if([p isEqualToString:@"/api/state"] && [method isEqualToString:@"POST"]){
        NSDictionary *snap=[NSJSONSerialization JSONObjectWithData:body options:0 error:nil];
        if([snap isKindOfClass:[NSDictionary class]] && [snap[@"ready"] boolValue]){
            NSDictionary *si=sessionInfo();
            if([si[@"inSession"] boolValue]) saveSnapshot(snap,NO); // 交易时段每分钟自动存档
        }
        return jsonBody(@{@"status":computeStatus()});
    }
    if([p isEqualToString:@"/api/archive/manual"] && [method isEqualToString:@"POST"]){
        NSDictionary *snap=[NSJSONSerialization JSONObjectWithData:body options:0 error:nil];
        if(![snap isKindOfClass:[NSDictionary class]]) snap=@{};
        NSString *minute=saveSnapshot(snap,YES);
        return jsonBody(@{@"ok":@YES,@"minute":minute,@"status":computeStatus()});
    }
    if([p isEqualToString:@"/api/archive/days"]){
        return jsonBody(@{@"days":archiveDays()});
    }
    if([p isEqualToString:@"/api/archive/day"]){
        NSString *date=query[@"date"]?:dateStrFromComp(bjComponents());
        return jsonBody(@{@"items":dayItems(date)});
    }
    if([p isEqualToString:@"/api/archive/snapshot"]){
        NSString *date=query[@"date"]?:@"";
        NSString *minute=query[@"minute"]?:@"";
        return jsonBody(snapshotFor(date,minute));
    }
    if([p isEqualToString:@"/api/archive/export"]){
        NSString *date=query[@"date"]?:dateStrFromComp(bjComponents());
        *outCT=@"text/csv";
        return exportCSV(date);
    }
    if([p isEqualToString:@"/api/open-folder"] && [method isEqualToString:@"POST"]){
        dispatch_async(dispatch_get_main_queue(), ^{
            [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:gArchivesDir]];
        });
        return jsonBody(@{@"ok":@YES});
    }
    if([p isEqualToString:@"/api/bye"] && [method isEqualToString:@"POST"]){
        return [NSData data];
    }
    *outStatus=@"404 Not Found";
    return [@"{\"error\":\"not found\"}" dataUsingEncoding:NSUTF8StringEncoding];
}

#pragma mark - HTTP 服务（GCD socket）

static int createServer(void){
    int fd=socket(AF_INET,SOCK_STREAM,0);
    int yes=1; setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&yes,sizeof(yes));
    struct sockaddr_in addr; memset(&addr,0,sizeof(addr));
    addr.sin_family=AF_INET; addr.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
    for(int port=gPort; port<gPort+20; port++){
        addr.sin_port=htons(port);
        if(bind(fd,(struct sockaddr*)&addr,sizeof(addr))==0){ gPort=port; break; }
    }
    listen(fd,32);
    return fd;
}

static void handleConnection(int client){
    struct timeval tv; tv.tv_sec=10; tv.tv_usec=0;
    setsockopt(client,SOL_SOCKET,SO_RCVTIMEO,&tv,sizeof(tv));
    NSMutableData *buf=[NSMutableData data];
    char tmp[8192];
    NSUInteger headerEnd=NSNotFound; NSUInteger contentLen=0;
    while(YES){
        ssize_t n=recv(client,tmp,sizeof(tmp),0);
        if(n<=0) break;
        [buf appendBytes:tmp length:(NSUInteger)n];
        NSString *sofar=[[NSString alloc] initWithData:buf encoding:NSUTF8StringEncoding]?:@"";
        if(headerEnd==NSNotFound){
            NSRange r=[sofar rangeOfString:@"\r\n\r\n"];
            if(r.location!=NSNotFound){
                headerEnd=r.location+4;
                NSString *head=[sofar substringToIndex:r.location];
                for(NSString *line in [head componentsSeparatedByString:@"\r\n"]){
                    if([line.lowercaseString hasPrefix:@"content-length:"]){
                        contentLen=[[[line componentsSeparatedByString:@":"] objectAtIndex:1] integerValue];
                    }
                }
            }
        }
        if(headerEnd!=NSNotFound && buf.length>=headerEnd+contentLen) break;
    }
    if(headerEnd==NSNotFound){ close(client); return; }
    NSString *raw=[[NSString alloc] initWithData:[buf subdataWithRange:NSMakeRange(0,headerEnd-4)] encoding:NSUTF8StringEncoding]?:@"";
    NSArray *lines=[raw componentsSeparatedByString:@"\r\n"];
    NSString *requestLine=lines.firstObject?:@"";
    NSArray *parts=[requestLine componentsSeparatedByString:@" "];
    NSString *method=parts.firstObject?:@"GET";
    NSString *target=parts.count>1?parts[1]:@"/";
    NSString *path=target, *qstr=@"";
    NSRange q=[target rangeOfString:@"?"];
    if(q.location!=NSNotFound){ path=[target substringToIndex:q.location]; qstr=[target substringFromIndex:q.location+1]; }

    NSData *body=[NSData data];
    if(buf.length>headerEnd) body=[buf subdataWithRange:NSMakeRange(headerEnd,buf.length-headerEnd)];

    NSString *ct=@"application/json", *status=@"200 OK";
    NSData *resp=routeRequest(method,path,queryParams(qstr),body,&ct,&status);
    // CSV 需要 Content-Disposition
    if([ct isEqualToString:@"text/csv"]){
        NSString *date=queryParams(qstr)[@"date"]?:dateStrFromComp(bjComponents());
        NSString *header=[NSString stringWithFormat:@"HTTP/1.1 %@\r\nContent-Type: text/csv; charset=utf-8\r\nContent-Disposition: attachment; filename=\"金姐打板存档_%@.csv\"\r\nContent-Length: %lu\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",status,date,(unsigned long)resp.length];
        NSData *hd=[header dataUsingEncoding:NSUTF8StringEncoding];
        send(client,hd.bytes,(size_t)hd.length,0);
        if(resp.length) send(client,resp.bytes,(size_t)resp.length,0);
    } else {
        sendResponse(client,status,ct,resp);
    }
    close(client);
}

static void startServer(void){
    int fd=createServer();
    dispatch_queue_t workQ=dispatch_queue_create("com.jjstock.http",DISPATCH_QUEUE_CONCURRENT);
    // 用独立线程阻塞 accept，避免 dispatch_source 在某些环境不触发 READ 事件
    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT,0), ^{
        while(YES){
            int client=accept(fd,NULL,NULL);
            if(client<0) continue;
            dispatch_async(workQ,^{ handleConnection(client); });
        }
    });
    NSLog(@"[金姐] HTTP 服务已启动 http://127.0.0.1:%d/",gPort);
}

#pragma mark - 顶栏透明拖拽条

/* WKWebView 铺满 contentView 会盖住原生拖拽区。
   仅覆盖顶栏左侧热区（只有 logo，无按钮），保留原生惯性与双击缩放。 */
@interface DragStripView : NSView
@end

@implementation DragStripView
- (void)mouseDown:(NSEvent *)event{
    if([self.window respondsToSelector:@selector(performWindowDragWithEvent:)]){
        [self.window performWindowDragWithEvent:event];
        return;
    }
    // macOS < 10.13 降级：仅在本次拖拽期间开启，结束即关，绝不全局常开
    self.window.movableByWindowBackground=YES;
    [super mouseDown:event];
}
- (void)mouseUp:(NSEvent *)event{
    self.window.movableByWindowBackground=NO;
    [super mouseUp:event];
}
@end

#pragma mark - 动态拖拽热区上报

/* 网页测量顶栏内第一个可交互元素的左缘与顶栏实际高度后经此上报。
   只持弱引用，避免 userContentController → handler → webView 的 retain cycle。 */
@interface DragRegionHandler : NSObject <WKScriptMessageHandler>
@property (nonatomic, weak) NSWindow *window;
@property (nonatomic, weak) NSView *dragStrip;
@end

@implementation DragRegionHandler
- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message{
    if(![message.name isEqualToString:@"dragRegion"]) return;
    NSDictionary *body=message.body;
    if(![body isKindOfClass:[NSDictionary class]]) return;
    __block CGFloat w=[body[@"w"] doubleValue];
    __block CGFloat h=[body[@"h"] doubleValue];
    if(!(w>0)||!(h>0)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSWindow *win=self.window;
        NSView *strip=self.dragStrip;
        if(!win||!strip) return;
        NSRect cb=win.contentView.bounds;
        if(w>NSWidth(cb)) w=NSWidth(cb);
        if(h>NSHeight(cb)) h=NSHeight(cb);
        strip.frame=NSMakeRect(0,NSHeight(cb)-h,w,h);
        NSLog(@"[金姐] 拖拽热区更新: %.0f x %.0f pt",w,h);
    });
}
@end

#pragma mark - AppDelegate

@interface AppDelegate : NSObject <NSApplicationDelegate, WKNavigationDelegate>
@property (strong) NSWindow *window;
@property (strong) WKWebView *webView;
@property (strong) DragStripView *dragStrip;
@property (strong) DragRegionHandler *dragHandler;
@end

@implementation AppDelegate

- (void)applicationDidFinishLaunching:(NSNotification *)note{
    ensureDirs();
    gFileQ=dispatch_queue_create("com.jjstock.file",DISPATCH_QUEUE_SERIAL);
    startServer();

    NSRect frame=NSMakeRect(0,0,1440,940);
    self.window=[[NSWindow alloc] initWithContentRect:frame
                                           styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskMiniaturizable|NSWindowStyleMaskResizable|NSWindowStyleMaskFullSizeContentView
                                             backing:NSBackingStoreBuffered defer:NO];
    [self.window setTitle:kAppName];
    [self.window center];
    [self.window setMinSize:NSMakeSize(900,600)];
    [self.window setAppearance:[NSAppearance appearanceNamed:NSAppearanceNameDarkAqua]];
    self.window.titlebarAppearsTransparent=YES;
    self.window.titleVisibility=NSWindowTitleHidden;
    [self.window.contentView setWantsLayer:YES];
    self.window.contentView.layer.backgroundColor=[NSColor colorWithRed:0.045 green:0.047 blue:0.055 alpha:1].CGColor;

    WKWebViewConfiguration *cfg=[WKWebViewConfiguration new];
    // 在文档开始时注入原生标志，HTML/CSS 用 html.native 切换 macOS 专属 padding
    WKUserContentController *ucc=[WKUserContentController new];
    NSString *flagJS=@"(function(){window.__JJ_NATIVE__=true;var mark=function(){if(document.documentElement)document.documentElement.classList.add('native');};mark();if(!document.documentElement)document.addEventListener('DOMContentLoaded',mark);})();";
    WKUserScript *flagScript=[[WKUserScript alloc] initWithSource:flagJS injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];
    [ucc addUserScript:flagScript];
    cfg.userContentController=ucc;

    self.webView=[[WKWebView alloc] initWithFrame:frame configuration:cfg];
    self.webView.navigationDelegate=self;
    self.webView.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;

    [self.window.contentView addSubview:self.webView];
    // 透明拖拽条叠在 webView 之上：默认 252x44 兜底，页面测量上报后按实际首个交互元素左缘/顶栏高度动态更新
    NSRect contentBounds=self.window.contentView.bounds;
    CGFloat hotZoneWidth=252.0;
    self.dragStrip=[[DragStripView alloc] initWithFrame:NSMakeRect(0,NSHeight(contentBounds)-44,hotZoneWidth,44)];
    self.dragStrip.autoresizingMask=NSViewMinYMargin|NSViewMaxXMargin; // 贴顶、贴左，随窗口缩放
    [self.window.contentView addSubview:self.dragStrip positioned:NSWindowAbove relativeTo:self.webView];

    DragRegionHandler *dragHandler=[DragRegionHandler new];
    dragHandler.window=self.window;
    dragHandler.dragStrip=self.dragStrip;
    self.dragHandler=dragHandler;
    [ucc addScriptMessageHandler:dragHandler name:@"dragRegion"];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(windowDidResize:) name:NSWindowDidResizeNotification object:self.window];

    [self.window makeKeyAndOrderFront:nil];

    // 用本地服务地址加载，页面内 /api/* 相对路径自动同源
    NSURL *url=[NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%d/",gPort]];
    [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender{ return YES; }

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation{
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,(int64_t)(0.25*NSEC_PER_SEC)),dispatch_get_main_queue(),^{
        [self reportDragRegion];
    });
}

- (void)reportDragRegion{
    [self.webView evaluateJavaScript:@"window.__reportDragRegion&&window.__reportDragRegion()" completionHandler:nil];
}

- (void)windowDidResize:(NSNotification *)notification{
    // 合并连续 resize 事件，布局稳定后重新测量
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(reportDragRegion) object:nil];
    [self performSelector:@selector(reportDragRegion) withObject:nil afterDelay:0.08];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error{
    NSLog(@"[金姐] 页面加载失败: %@",error.localizedDescription);
}

@end

int main(int argc,const char *argv[]){
    @autoreleasepool {
        NSApplication *app=[NSApplication sharedApplication];
        AppDelegate *delegate=[AppDelegate new];
        app.delegate=delegate;
        [app run];
    }
    return 0;
}
