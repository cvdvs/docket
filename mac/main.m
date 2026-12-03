// Docket.app: a native window onto the local Docket server.
//
// The server is not part of this app. It runs as a LaunchAgent (scripts/install-mac.sh
// sets one up) whether or not this window is open, so other devices keep working when
// the app is closed. If the server isn't answering at launch, the app kickstarts the
// agent once and waits up to ~20 s before showing what to do.
//
// There are two windows: the main one, and a small panel (the mini window) that shows
// the page's #/mini view and floats above other apps. The page opens and closes it
// through window.webkit.messageHandlers.docket; see "page messages" below.
//
// Plain Objective-C, so it builds with the Command Line Tools alone: no Xcode, no Swift.

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// The port and the LaunchAgent's name come from Info.plist, where build.sh writes them.
static NSString *Setting(NSString *key, NSString *fallback) {
  id v = [[NSBundle mainBundle] objectForInfoDictionaryKey:key];
  return [v isKindOfClass:[NSString class]] && [v length] ? v : fallback;
}
static NSString *Base(void) { return [NSString stringWithFormat:@"http://127.0.0.1:%@/", Setting(@"DocketPort", @"4890")]; }
static NSString *Agent(void) { return Setting(@"DocketAgent", @"local.docket"); }

// The mini window never takes the keyboard: you can cross something off in it and keep
// typing in the app you were in. So it is never the key window, and its web view has
// to accept the click that would otherwise only have selected the window.
@interface MiniPanel : NSPanel
@end
@implementation MiniPanel
- (BOOL)canBecomeKeyWindow { return NO; }
@end
@interface MiniWebView : WKWebView
@end
@implementation MiniWebView
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

@interface AppDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler>
@property (strong) NSWindow *window;
@property (strong) WKWebView *web;
@property (strong) NSPanel *mini;
@property (strong) WKWebView *miniWeb;
@property (assign) BOOL mainClosed;
@property (assign) BOOL quitting;
@property (assign) BOOL kicked;
@property (assign) NSInteger tries;
@end

@implementation AppDelegate

// The page's ground, in light and in dark, so that a window matches the page before it
// loads and around it afterwards.
+ (NSColor *)ground {
  return [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *look) {
    BOOL dark = [[look bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]]
                  isEqualToString:NSAppearanceNameDarkAqua];
    CGFloat v = dark ? 0x13 / 255.0 : 1.0;
    return [NSColor colorWithSRGBRed:v green:v blue:v alpha:1];
  }];
}

// Light, dark, or whatever the system is on ("auto", or anything else). The page is where
// it is picked. The app follows, so that its title bars and the ground behind the page
// match, and keeps the choice for the next launch, when no page has loaded yet.
- (void)applyMode:(id)mode {
  NSString *name = [mode isEqual:@"dark"] ? NSAppearanceNameDarkAqua : [mode isEqual:@"light"] ? NSAppearanceNameAqua : nil;
  NSApp.appearance = name ? [NSAppearance appearanceNamed:name] : nil;
  if (name) [[NSUserDefaults standardUserDefaults] setObject:mode forKey:@"DocketMode"];
  else [[NSUserDefaults standardUserDefaults] removeObjectForKey:@"DocketMode"];
}

- (void)applicationDidFinishLaunching:(NSNotification *)note {
  [self applyMode:[[NSUserDefaults standardUserDefaults] stringForKey:@"DocketMode"]];
  [self buildMenu];
  self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1360, 880)
                                            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                      NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                              backing:NSBackingStoreBuffered
                                                defer:NO];
  self.window.title = @"Docket";
  self.window.titlebarAppearsTransparent = YES;
  self.window.backgroundColor = [AppDelegate ground];
  self.window.minSize = NSMakeSize(420, 480);
  self.window.releasedWhenClosed = NO;
  self.window.delegate = self;
  [self.window center];
  [self.window setFrameAutosaveName:@"DocketMainWindow"];

  self.web = [self webOfClass:[WKWebView class] in:self.window.contentView];
  self.web.allowsBackForwardNavigationGestures = YES;
  [self.window makeKeyAndOrderFront:nil];
  [NSApp activateIgnoringOtherApps:YES];

  [self showPage:@"Opening Docket…" detail:nil];
  [self probe];
}

// Both windows show the same page, so they share one way of making a web view.
- (WKWebView *)webOfClass:(Class)cls in:(NSView *)host {
  WKWebViewConfiguration *cfg = [WKWebViewConfiguration new];
  cfg.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
  [cfg.userContentController addScriptMessageHandler:self name:@"docket"];
  WKWebView *web = [[cls alloc] initWithFrame:host.bounds configuration:cfg];
  web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  web.navigationDelegate = self;
  web.UIDelegate = self;
  @try { [web setValue:@NO forKey:@"drawsBackground"]; } @catch (NSException *e) {}
  [host addSubview:web];
  return web;
}

// ------------------------------------------------------------------ windows

// The app quits when neither window is left (windowWillClose: below), not when the
// main one closes: the mini window can stay up on its own.
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { return NO; }

// A click on the Dock icon brings the main window back.
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
  [self showMain:nil];
  return NO;
}

- (void)showMain:(id)hash {
  self.mainClosed = NO;
  if (self.window.isMiniaturized) [self.window deminiaturize:nil];
  [self.window makeKeyAndOrderFront:nil];
  [NSApp activateIgnoringOtherApps:YES];
  // Only a plain Docket route is handed to the page.
  if ([hash isKindOfClass:[NSString class]] &&
      [hash rangeOfString:@"^#/[A-Za-z0-9/_%.~-]*$" options:NSRegularExpressionSearch].location != NSNotFound) {
    [self.web evaluateJavaScript:[NSString stringWithFormat:@"location.hash = '%@'", hash] completionHandler:nil];
  }
}
- (void)showMainWindow:(id)sender { [self showMain:nil]; }

- (void)openMini {
  if (!self.mini) {
    NSRect screen = (self.window.screen ?: [NSScreen mainScreen]).visibleFrame;
    NSPanel *p = [[MiniPanel alloc] initWithContentRect:NSMakeRect(0, 0, 300, MIN(600, floor(screen.size.height * 0.7)))
                                              styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                        NSWindowStyleMaskResizable | NSWindowStyleMaskNonactivatingPanel
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    p.title = @"Docket Mini";
    p.titleVisibility = NSWindowTitleHidden;
    p.titlebarAppearsTransparent = YES;
    p.backgroundColor = [AppDelegate ground];
    p.releasedWhenClosed = NO;
    p.delegate = self;
    // It floats above other apps, on every Space, and stays when Docket is hidden or in
    // the background. A click in it doesn't pull Docket forward.
    p.floatingPanel = YES;
    p.hidesOnDeactivate = NO;
    p.canHide = NO;
    p.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    p.minSize = NSMakeSize(250, 220);
    p.maxSize = NSMakeSize(460, 1000);
    [p standardWindowButton:NSWindowMiniaturizeButton].hidden = YES;
    [p standardWindowButton:NSWindowZoomButton].hidden = YES;
    // The first time it sits in the top right corner. After that, wherever it was left.
    [p setFrameOrigin:NSMakePoint(NSMaxX(screen) - p.frame.size.width - 24, NSMaxY(screen) - p.frame.size.height - 24)];
    [p setFrameAutosaveName:@"DocketMiniWindow"];
    self.miniWeb = [self webOfClass:[MiniWebView class] in:p.contentView];
    self.mini = p;
  }
  [self loadMini];
  [self.mini orderFrontRegardless];
  [self miniChanged:YES];
}

- (void)loadMini {
  [self.miniWeb loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:[Base() stringByAppendingString:@"#/mini"]]]];
}

- (void)toggleMini:(id)sender {
  if (self.mini.isVisible) [self.mini close]; else [self openMini];
}

// Remembered for the next launch, and the page's button shows it.
- (void)miniChanged:(BOOL)open {
  [[NSUserDefaults standardUserDefaults] setBool:open forKey:@"DocketMiniOpen"];
  [self tell:self.web miniIsOpen:open];
}
- (void)tell:(WKWebView *)web miniIsOpen:(BOOL)open {
  [web evaluateJavaScript:[NSString stringWithFormat:@"window.docketMini && window.docketMini(%@)", open ? @"true" : @"false"]
        completionHandler:nil];
}

// Quitting closes the windows as well. That isn't the same as closing the mini window
// by hand: it should still come back at the next launch.
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
  self.quitting = YES;
  return NSTerminateNow;
}

- (void)windowWillClose:(NSNotification *)note {
  if (self.quitting) return;
  if (note.object == self.mini) [self miniChanged:NO];
  else if (note.object == self.window) self.mainClosed = YES;
  else return;
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.mainClosed && !self.mini.isVisible) [NSApp terminate:nil];
  });
}

// ------------------------------------------------------------------ page messages

// The page talks to the app with window.webkit.messageHandlers.docket.postMessage({act: …}):
//   mini    show or hide the mini window
//   main    bring the main window forward, at {hash} when there is one
//   ready   the page has loaded and asks whether the mini window is open
//   mode    light or dark was picked in the page: {mode} is "light", "dark" or "auto"
// Only Docket's own page is listened to.
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
  WKSecurityOrigin *from = message.frameInfo.securityOrigin;
  BOOL ours = message.frameInfo.isMainFrame &&
              ([from.host isEqualToString:@"127.0.0.1"] || [from.host isEqualToString:@"localhost"]) &&
              from.port == Setting(@"DocketPort", @"4890").integerValue;
  if (!ours || ![message.body isKindOfClass:[NSDictionary class]]) return;
  NSString *act = message.body[@"act"];
  if (![act isKindOfClass:[NSString class]]) return;
  if ([act isEqualToString:@"mini"]) [self toggleMini:nil];
  else if ([act isEqualToString:@"main"]) [self showMain:message.body[@"hash"]];
  else if ([act isEqualToString:@"ready"]) [self tell:message.webView miniIsOpen:self.mini.isVisible];
  else if ([act isEqualToString:@"mode"]) [self applyMode:message.body[@"mode"]];
}

// ------------------------------------------------------------------ server

- (void)probe {
  NSURLRequest *req = [NSURLRequest requestWithURL:[NSURL URLWithString:[Base() stringByAppendingString:@"api/health"]]
                                       cachePolicy:NSURLRequestReloadIgnoringLocalCacheData
                                   timeoutInterval:1.5];
  [[[NSURLSession sharedSession] dataTaskWithRequest:req completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (!e && [(NSHTTPURLResponse *)r statusCode] == 200) {
        [self.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:Base()]]];
        // The mini window comes back if it was open when the app last quit.
        if ([[NSUserDefaults standardUserDefaults] boolForKey:@"DocketMiniOpen"] && !self.mini.isVisible) [self openMini];
        return;
      }
      if (!self.kicked) { self.kicked = YES; [self kickstart]; }
      if (++self.tries > 40) {
        [self showPage:@"Docket isn't answering."
                detail:[NSString stringWithFormat:@"Open Terminal and run <code>launchctl kickstart -k gui/$(id -u)/%@</code>, then press ⌘R here.", Agent()]];
        return;
      }
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [self probe]; });
    });
  }] resume];
}

- (void)kickstart {
  NSTask *t = [NSTask new];
  t.executableURL = [NSURL fileURLWithPath:@"/bin/launchctl"];
  t.arguments = @[ @"kickstart", [NSString stringWithFormat:@"gui/%d/%@", getuid(), Agent()] ];
  [t launchAndReturnError:nil];
}

- (void)showPage:(NSString *)title detail:(NSString *)detail {
  NSString *html = [NSString stringWithFormat:
    @"<!doctype html><meta charset=utf-8><style>"
     "html{color-scheme:light dark}"
     "body{margin:0;height:100vh;display:grid;place-items:center;background:#FFFFFF;color:#1A1A1B;"
     "font:18px/1.5 -apple-system,system-ui,sans-serif}div{max-width:30rem;padding:24px}"
     "p{color:#4A4A47}code{font:14px ui-monospace,Menlo,monospace}"
     "@media(prefers-color-scheme:dark){body{background:#131313;color:#EFEFEC}p{color:#A9A9A4}}"
     "</style><div><h2 style='font-weight:600'>%@</h2>%@</div>",
    title, detail ? [NSString stringWithFormat:@"<p>%@</p>", detail] : @""];
  [self.web loadHTMLString:html baseURL:nil];
}

// ------------------------------------------------------------------ web view

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
                                                     decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
  NSURL *u = action.request.URL;
  BOOL local = [u.host isEqualToString:@"127.0.0.1"] || [u.host isEqualToString:@"localhost"] ||
               [@[ @"about", @"blob", @"data" ] containsObject:(u.scheme ?: @"")];
  if (!local && action.navigationType == WKNavigationTypeLinkActivated) {
    [[NSWorkspace sharedWorkspace] openURL:u];
    decide(WKNavigationActionPolicyCancel);
    return;
  }
  decide(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
  if (error.code == NSURLErrorCancelled) return;
  if (webView == self.miniWeb) {
    // The server may be restarting. Keep trying while the mini window is open.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      if (self.mini.isVisible) [self loadMini];
    });
    return;
  }
  self.kicked = NO;
  self.tries = 0;
  [self showPage:@"Waking Docket…" detail:nil];
  [self probe];
}

// A long-lived web view can lose its page when macOS reclaims memory. Load it again.
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { [webView reload]; }

// Links that ask for a new window open in the default browser.
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
                                                     forNavigationAction:(WKNavigationAction *)action
                                                          windowFeatures:(WKWindowFeatures *)features {
  if (action.request.URL) [[NSWorkspace sharedWorkspace] openURL:action.request.URL];
  return nil;
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message
                                                       initiatedByFrame:(WKFrameInfo *)frame
                                                      completionHandler:(void (^)(void))done {
  NSAlert *a = [NSAlert new];
  a.messageText = message;
  [a beginSheetModalForWindow:webView.window completionHandler:^(NSModalResponse r) { done(); }];
}

// ------------------------------------------------------------------ menu

- (void)goHome:(id)sender {
  [self.web evaluateJavaScript:@"location.hash = '#/today'" completionHandler:nil];
}
- (void)reloadPage:(id)sender {
  if (self.web.URL && [self.web.URL.host isEqualToString:@"127.0.0.1"]) [self.web reload];
  else { self.kicked = NO; self.tries = 0; [self probe]; }
  if (self.mini.isVisible) [self loadMini];
}
- (void)goBack:(id)sender { [self.web goBack]; }
- (void)goForward:(id)sender { [self.web goForward]; }

- (NSMenu *)menu:(NSString *)title in:(NSMenu *)bar {
  NSMenuItem *holder = [NSMenuItem new];
  NSMenu *m = [[NSMenu alloc] initWithTitle:title];
  holder.submenu = m;
  [bar addItem:holder];
  return m;
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
  if (item.action == @selector(toggleMini:)) item.state = self.mini.isVisible ? NSControlStateValueOn : NSControlStateValueOff;
  return YES;
}

- (void)buildMenu {
  NSMenu *bar = [NSMenu new];
  NSMenu *app = [self menu:@"Docket" in:bar];
  [app addItemWithTitle:@"About Docket" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
  [app addItem:[NSMenuItem separatorItem]];
  [app addItemWithTitle:@"Hide Docket" action:@selector(hide:) keyEquivalent:@"h"];
  [app addItemWithTitle:@"Quit Docket" action:@selector(terminate:) keyEquivalent:@"q"];

  NSMenu *edit = [self menu:@"Edit" in:bar];
  [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
  [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
  [edit addItem:[NSMenuItem separatorItem]];
  [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
  [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
  [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
  [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];

  NSMenu *view = [self menu:@"View" in:bar];
  [[view addItemWithTitle:@"Home" action:@selector(goHome:) keyEquivalent:@"1"] setTarget:self];
  [view addItem:[NSMenuItem separatorItem]];
  [[view addItemWithTitle:@"Back" action:@selector(goBack:) keyEquivalent:@"["] setTarget:self];
  [[view addItemWithTitle:@"Forward" action:@selector(goForward:) keyEquivalent:@"]"] setTarget:self];
  [[view addItemWithTitle:@"Reload" action:@selector(reloadPage:) keyEquivalent:@"r"] setTarget:self];

  NSMenu *win = [self menu:@"Window" in:bar];
  [win addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
  [win addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
  [win addItem:[NSMenuItem separatorItem]];
  [[win addItemWithTitle:@"Main Window" action:@selector(showMainWindow:) keyEquivalent:@"0"] setTarget:self];
  [[win addItemWithTitle:@"Mini Window" action:@selector(toggleMini:) keyEquivalent:@"M"] setTarget:self];  // ⇧⌘M

  NSApp.mainMenu = bar;
  NSApp.windowsMenu = win;
}

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    static AppDelegate *delegate;  // NSApp holds its delegate weakly
    NSApplication *app = [NSApplication sharedApplication];
    app.activationPolicy = NSApplicationActivationPolicyRegular;
    delegate = [AppDelegate new];
    app.delegate = delegate;
    [app run];
  }
  return 0;
}
