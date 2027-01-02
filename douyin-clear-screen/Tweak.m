// DouyinClearScreen — 抖音清屏插件（适配抖音 41.7.2，iOS 15+，arm64/arm64e）
// 功能：悬浮「清屏」按钮，点一下隐藏所有文字/UI 只留视频，再点恢复。
//       按钮可拖动；长按按钮打开设置：大小、透明度、自定义图片。
//       设置保存在本机（NSUserDefaults + Documents），重启不丢。
// 原理：不依赖抖音私有类名，遍历窗口视图树隐藏 UI 元素，保留含视频图层的视图。
#import <UIKit/UIKit.h>
#import <AVFoundation/AVFoundation.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>

static UIButton *gButton = nil;
static BOOL gCleared = NO;
static NSMutableSet<UIView *> *gHiddenViews = nil;
static NSTimer *gTimer = nil;
static UIView *gPanel = nil;
static NSTimer *gAutoHideTimer = nil;
static BOOL gButtonFaded = NO;
static BOOL gTapInstalled = NO;
static UIWindow *gCoverWindow = nil;

static NSString *const kSizeKey = @"DCSButtonSize";
static NSString *const kOpacityKey = @"DCSButtonOpacity";
static NSString *const kAutoHideKey = @"DCSAutoHide";
static NSString *const kEnhanceKey = @"DCSEnhance";
static BOOL AutoHideEnabled(void) {
    id v = [[NSUserDefaults standardUserDefaults] objectForKey:kAutoHideKey];
    return v ? [v boolValue] : YES;
}
static BOOL EnhanceEnabled(void) {
    id v = [[NSUserDefaults standardUserDefaults] objectForKey:kEnhanceKey];
    return v ? [v boolValue] : YES;
}

static CGFloat ButtonSize(void) {
    CGFloat v = [[NSUserDefaults standardUserDefaults] floatForKey:kSizeKey];
    return v > 0 ? v : 56;
}
static CGFloat ButtonOpacity(void) {
    CGFloat v = [[NSUserDefaults standardUserDefaults] floatForKey:kOpacityKey];
    return v > 0 ? v : 0.85;
}
static NSString *ButtonImagePath(void) {
    NSString *docs = NSSearchPathForDirectoriesInDomains(
        NSDocumentDirectory, NSUserDomainMask, YES).firstObject;
    return [docs stringByAppendingPathComponent:@"dcs_button.png"];
}

static BOOL ViewContainsVideoLayer(UIView *view) {
    Class avLayer = NSClassFromString(@"AVPlayerLayer");
    Class metalLayer = NSClassFromString(@"CAMetalLayer");
    Class glLayer = NSClassFromString(@"CAEAGLLayer");
    NSMutableArray<CALayer *> *stack = [NSMutableArray arrayWithObject:view.layer];
    while (stack.count) {
        CALayer *layer = stack.lastObject;
        [stack removeLastObject];
        if ((avLayer && [layer isKindOfClass:avLayer]) ||
            (metalLayer && [layer isKindOfClass:metalLayer]) ||
            (glLayer && [layer isKindOfClass:glLayer])) {
            return YES;
        }
        [stack addObjectsFromArray:layer.sublayers ?: @[]];
    }
    return NO;
}

static BOOL IsUIElement(UIView *view) {
    return [view isKindOfClass:[UILabel class]] ||
           [view isKindOfClass:[UIButton class]] ||
           [view isKindOfClass:[UIImageView class]] ||
           [view isKindOfClass:[UITextView class]] ||
           [view isKindOfClass:[UITextField class]] ||
           [view isKindOfClass:[UISwitch class]] ||
           [view isKindOfClass:[UISlider class]] ||
           [view isKindOfClass:[UIProgressView class]] ||
           [view isKindOfClass:[UITabBar class]] ||
           [view isKindOfClass:[UINavigationBar class]] ||
           [view isKindOfClass:[UIToolbar class]] ||
           [view isKindOfClass:[UISegmentedControl class]] ||
           [view isKindOfClass:[UIPageControl class]] ||
           [view isKindOfClass:[UIActivityIndicatorView class]];
}

static void HideInView(UIView *view, CGRect windowBounds) {
    for (UIView *sub in [view.subviews copy]) {
        if (sub == gButton || sub == gPanel || sub.hidden) continue;
        if (IsUIElement(sub)) {
            sub.hidden = YES;
            [gHiddenViews addObject:sub];
            continue;
        }
        BOOL hasVideo = ViewContainsVideoLayer(sub);
        CGRect frame = [sub convertRect:sub.bounds toView:nil];
        BOOL fullScreen = (frame).size.width >= (windowBounds).size.width * 0.9 &&
                          (frame).size.height >= (windowBounds).size.height * 0.7;
        if (!hasVideo && !fullScreen) {
            sub.hidden = YES;
            [gHiddenViews addObject:sub];
        } else {
            HideInView(sub, windowBounds);
        }
    }
}

static UIWindow *MainWindow(void) {
    for (UIScene *scene in [UIApplication sharedApplication].connectedScenes) {
        if (![scene isKindOfClass:[UIWindowScene class]]) continue;
        for (UIWindow *w in ((UIWindowScene *)scene).windows) {
            if (w.isKeyWindow) return w;
        }
        UIWindow *first = ((UIWindowScene *)scene).windows.firstObject;
        if (first) return first;
    }
    return [UIApplication sharedApplication].keyWindow;
}

static void ApplyClear(void) {
    UIWindow *window = MainWindow();
    if (!window) return;
    if (!gHiddenViews) gHiddenViews = [NSMutableSet set];
    HideInView(window, window.bounds);
    [window bringSubviewToFront:gButton];
    if (gPanel) [window bringSubviewToFront:gPanel];
}

static void RestoreAll(void) {
    for (UIView *v in gHiddenViews) v.hidden = NO;
    [gHiddenViews removeAllObjects];
}

static void ApplyButtonStyle(void) {
    if (!gButton) return;
    CGFloat size = ButtonSize();
    CGPoint center = gButton.center;
    BOOL hasImage = [[NSFileManager defaultManager] fileExistsAtPath:ButtonImagePath()];
    if (hasImage) {
        UIImage *img = [UIImage imageWithContentsOfFile:ButtonImagePath()];
        [gButton setImage:img forState:UIControlStateNormal];
        [gButton setTitle:nil forState:UIControlStateNormal];
        gButton.imageView.contentMode = UIViewContentModeScaleAspectFill;
        gButton.backgroundColor = [UIColor clearColor];
        gButton.layer.borderWidth = 0;
        gButton.frame = CGRectMake(0, 0, size, size);
        gButton.layer.cornerRadius = size / 2;
        gButton.clipsToBounds = YES;
    } else {
        [gButton setImage:nil forState:UIControlStateNormal];
        [gButton setTitle:gCleared ? @"显示" : @"清屏" forState:UIControlStateNormal];
        gButton.backgroundColor = [[UIColor blackColor] colorWithAlphaComponent:0.55];
        gButton.layer.borderWidth = 0.5;
        gButton.frame = CGRectMake(0, 0, size, size * 0.64);
        gButton.layer.cornerRadius = size * 0.32;
        gButton.clipsToBounds = NO;
    }
    gButton.center = center;
    gButton.alpha = gButtonFaded ? 0 : (gCleared ? ButtonOpacity() * 0.55 : ButtonOpacity());
    gButton.userInteractionEnabled = !gButtonFaded;
}


static void FadeButton(BOOL show) {
    gButtonFaded = !show;
    if (!gButton) return;
    gButton.userInteractionEnabled = show;
    [UIView animateWithDuration:0.45 animations:^{
        gButton.alpha = show ? (gCleared ? ButtonOpacity() * 0.55 : ButtonOpacity()) : 0;
    }];
}
static void ScheduleAutoHide(void) {
    [gAutoHideTimer invalidate];
    gAutoHideTimer = nil;
    if (!gCleared || !AutoHideEnabled()) return;
    gAutoHideTimer = [NSTimer scheduledTimerWithTimeInterval:2.5 repeats:NO
        block:^(NSTimer *t) { @try { if (gCleared) FadeButton(NO); } @catch (NSException *e) {} }];
}
static void RefreshStatusBar(void) {
    UIWindow *w = MainWindow();
    UIViewController *vc = w.rootViewController;
    [vc setNeedsStatusBarAppearanceUpdate];
    [vc.childViewControllers makeObjectsPerformSelector:@selector(setNeedsStatusBarAppearanceUpdate)];
    // 兜底1：旧式全局开关（抖音的 VC 子类可能重写了 prefersStatusBarHidden）
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [[UIApplication sharedApplication] setStatusBarHidden:gCleared
                                            withAnimation:UIStatusBarAnimationFade];
#pragma clang diagnostic pop
    // 兜底2：直接藏状态栏窗口（iPad 上尤其有效）
    for (UIScene *scene in [UIApplication sharedApplication].connectedScenes) {
        if (![scene isKindOfClass:[UIWindowScene class]]) continue;
        for (UIWindow *win in ((UIWindowScene *)scene).windows) {
            NSString *cls = NSStringFromClass([win class]);
            if ([cls containsString:@"StatusBar"]) {
                win.hidden = gCleared;
                win.alpha = gCleared ? 0 : 1;
            }
        }
    }
    // 兜底3：系统不让藏时（iPad 多任务等），用最高层级黑色条盖住状态栏区域
    if (gCleared) {
        UIWindow *mw = MainWindow();
        CGFloat h = mw.safeAreaInsets.top;
        if (h < 20) h = 50;
        if (!gCoverWindow && mw.windowScene) {
            gCoverWindow = [[UIWindow alloc] initWithWindowScene:mw.windowScene];
            gCoverWindow.windowLevel = UIWindowLevelStatusBar + 1000;
            gCoverWindow.backgroundColor = [UIColor blackColor];
            gCoverWindow.userInteractionEnabled = NO;
            gCoverWindow.rootViewController = [UIViewController new];
            gCoverWindow.rootViewController.view.backgroundColor = [UIColor blackColor];
        }
        if (gCoverWindow) {
            gCoverWindow.frame = CGRectMake(0, 0, mw.bounds.size.width, h);
            gCoverWindow.hidden = NO;
        }
    } else if (gCoverWindow) {
        gCoverWindow.hidden = YES;
    }
}
static void EnhanceVideoInView(UIView *view) {
    // 强制最高码率/分辨率 + 轻度色彩/锐化滤镜（运行时取 CIFilter，避免多链接框架）
    NSMutableArray<CALayer *> *stack = [NSMutableArray arrayWithObject:view.layer];
    while (stack.count) {
        CALayer *layer = stack.lastObject;
        [stack removeLastObject];
        if ([layer isKindOfClass:[AVPlayerLayer class]]) {
            AVPlayer *player = ((AVPlayerLayer *)layer).player;
            AVPlayerItem *item = player.currentItem;
            if (item) {
                item.preferredPeakBitRate = EnhanceEnabled() ? 100000000 : 0;
                if (@available(iOS 15.0, *)) {
                    item.preferredMaximumResolution = EnhanceEnabled()
                        ? CGSizeMake(3840, 2160) : CGSizeMake(0, 0);
                }
            }
            layer.filters = nil; // CIFilter 挂在 AVPlayerLayer 上会黑屏，已移除，只保留最高码率/分辨率
        }
        [stack addObjectsFromArray:layer.sublayers ?: @[]];
    }
}
static void ToggleClear(void) {
    gCleared = !gCleared;
    gButtonFaded = NO;
    ApplyButtonStyle();
    RefreshStatusBar();
    if (gCleared) {
        ApplyClear();
        ScheduleAutoHide();
        [gTimer invalidate];
        gTimer = [NSTimer scheduledTimerWithTimeInterval:0.5
                                                   repeats:YES
                                                     block:^(NSTimer *t) {
            @try { if (gCleared) { ApplyClear(); RefreshStatusBar(); EnhanceVideoInView(MainWindow()); } } @catch (NSException *e) {}
        }];
    } else {
        [gTimer invalidate];
        gTimer = nil;
        [gAutoHideTimer invalidate];
        gAutoHideTimer = nil;
        FadeButton(YES);
        RestoreAll();
        EnhanceVideoInView(MainWindow());
    }
}

@interface DCSController : NSObject <UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIGestureRecognizerDelegate>
@end

static DCSController *gController = nil;

static UIViewController *TopViewController(void) {
    UIViewController *vc = MainWindow().rootViewController;
    while (vc.presentedViewController) vc = vc.presentedViewController;
    return vc;
}

static UILabel *PanelLabel(NSString *text, CGFloat y, CGFloat w) {
    UILabel *l = [[UILabel alloc] initWithFrame:CGRectMake(16, y, w - 32, 22)];
    l.text = text;
    l.textColor = [UIColor whiteColor];
    l.font = [UIFont systemFontOfSize:14];
    return l;
}

@implementation DCSController
- (BOOL)gestureRecognizer:(UIGestureRecognizer *)g
    shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)other {
    return YES;
}
- (BOOL)gestureRecognizer:(UIGestureRecognizer *)g shouldReceiveTouch:(UITouch *)touch {
    return touch.view != gButton && ![touch.view isDescendantOfView:gPanel ?: gButton];
}
- (void)windowTap:(UITapGestureRecognizer *)g {
    @try {
        if (!gCleared || !AutoHideEnabled()) return;
        if (gButtonFaded) { FadeButton(YES); ScheduleAutoHide(); }
        else ScheduleAutoHide();
    } @catch (NSException *e) {}
}
- (void)autoHideChanged:(UISwitch *)sw {
    [[NSUserDefaults standardUserDefaults] setBool:sw.on forKey:kAutoHideKey];
    if (!sw.on) { [gAutoHideTimer invalidate]; FadeButton(YES); }
    else if (gCleared) ScheduleAutoHide();
}
- (void)enhanceChanged:(UISwitch *)sw {
    [[NSUserDefaults standardUserDefaults] setBool:sw.on forKey:kEnhanceKey];
    EnhanceVideoInView(MainWindow());
}
- (void)tap:(UIButton *)sender {
    @try { ToggleClear(); } @catch (NSException *e) { NSLog(@"[DCS] tap %@", e); }
}
- (void)pan:(UIPanGestureRecognizer *)g {
    UIView *v = g.view;
    CGPoint t = [g translationInView:v.superview];
    v.center = CGPointMake(v.center.x + t.x, v.center.y + t.y);
    [g setTranslation:CGPointMake(0, 0) inView:v.superview];
}
- (void)longPress:(UILongPressGestureRecognizer *)g {
    if (g.state == UIGestureRecognizerStateBegan) [self showPanel];
}
- (void)closePanel {
    [gPanel removeFromSuperview];
    gPanel = nil;
}
- (void)sizeChanged:(UISlider *)s {
    [[NSUserDefaults standardUserDefaults] setFloat:s.value forKey:kSizeKey];
    ApplyButtonStyle();
}
- (void)opacityChanged:(UISlider *)s {
    [[NSUserDefaults standardUserDefaults] setFloat:s.value forKey:kOpacityKey];
    ApplyButtonStyle();
}
- (void)pickImage {
    UIImagePickerController *picker = [UIImagePickerController new];
    picker.sourceType = UIImagePickerControllerSourceTypePhotoLibrary;
    picker.allowsEditing = YES;
    picker.delegate = self;
    [self closePanel];
    [TopViewController() presentViewController:picker animated:YES completion:nil];
}
- (void)removeImage {
    [[NSFileManager defaultManager] removeItemAtPath:ButtonImagePath() error:nil];
    ApplyButtonStyle();
    [self closePanel];
}
- (void)imagePickerController:(UIImagePickerController *)picker
        didFinishPickingMediaWithInfo:(NSDictionary *)info {
    UIImage *img = info[UIImagePickerControllerEditedImage] ?: info[UIImagePickerControllerOriginalImage];
    if (img) {
        [UIImagePNGRepresentation(img) writeToFile:ButtonImagePath() atomically:YES];
        ApplyButtonStyle();
    }
    [picker dismissViewControllerAnimated:YES completion:nil];
}
- (void)imagePickerControllerDidCancel:(UIImagePickerController *)picker {
    [picker dismissViewControllerAnimated:YES completion:nil];
}
- (void)showPanel {
    if (gPanel) { [self closePanel]; return; }
    UIWindow *window = MainWindow();
    if (!window) return;
    CGFloat w = MIN((window.bounds).size.width - 48, 320);
    CGFloat h = 450;
    gPanel = [[UIView alloc] initWithFrame:CGRectMake(
        ((window.bounds).size.width - w) / 2,
        ((window.bounds).size.height - h) / 2, w, h)];
    gPanel.backgroundColor = [[UIColor colorWithWhite:0.09 alpha:1] colorWithAlphaComponent:0.96];
    gPanel.layer.cornerRadius = 16;
    gPanel.layer.borderWidth = 0.5;
    gPanel.layer.borderColor = [[UIColor whiteColor] colorWithAlphaComponent:0.25].CGColor;

    UILabel *title = PanelLabel(@"清屏按钮设置", 14, w);
    title.font = [UIFont systemFontOfSize:17 weight:UIFontWeightSemibold];
    [gPanel addSubview:title];

    [gPanel addSubview:PanelLabel(@"大小", 52, w)];
    UISlider *size = [[UISlider alloc] initWithFrame:CGRectMake(16, 76, w - 32, 30)];
    size.minimumValue = 36;
    size.maximumValue = 110;
    size.value = ButtonSize();
    [size addTarget:self action:@selector(sizeChanged:) forControlEvents:UIControlEventValueChanged];
    [gPanel addSubview:size];

    [gPanel addSubview:PanelLabel(@"透明度", 116, w)];
    UISlider *opacity = [[UISlider alloc] initWithFrame:CGRectMake(16, 140, w - 32, 30)];
    opacity.minimumValue = 0.15;
    opacity.maximumValue = 1.0;
    opacity.value = ButtonOpacity();
    [opacity addTarget:self action:@selector(opacityChanged:) forControlEvents:UIControlEventValueChanged];
    [gPanel addSubview:opacity];


    [gPanel addSubview:PanelLabel(@"清屏后图标自动隐藏（点屏幕显示）", 180, w)];
    UISwitch *autoHide = [[UISwitch alloc] initWithFrame:CGRectMake(w - 68, 176, 52, 32)];
    autoHide.on = AutoHideEnabled();
    [autoHide addTarget:self action:@selector(autoHideChanged:) forControlEvents:UIControlEventValueChanged];
    [gPanel addSubview:autoHide];

    [gPanel addSubview:PanelLabel(@"画质增强（强制最高码率/分辨率）", 224, w)];
    UISwitch *enhance = [[UISwitch alloc] initWithFrame:CGRectMake(w - 68, 220, 52, 32)];
    enhance.on = EnhanceEnabled();
    [enhance addTarget:self action:@selector(enhanceChanged:) forControlEvents:UIControlEventValueChanged];
    [gPanel addSubview:enhance];

    [gPanel addSubview:PanelLabel(@"按钮图片", 268, w)];

    UIButton *pick = [UIButton buttonWithType:UIButtonTypeSystem];
    pick.frame = CGRectMake(16, 294, (w - 40) / 2, 42);
    [pick setTitle:@"从相册选图" forState:UIControlStateNormal];
    pick.backgroundColor = [UIColor colorWithRed:0.04 green:0.34 blue:0.82 alpha:1];
    [pick setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    pick.layer.cornerRadius = 10;
    [pick addTarget:self action:@selector(pickImage) forControlEvents:UIControlEventTouchUpInside];
    [gPanel addSubview:pick];

    UIButton *remove = [UIButton buttonWithType:UIButtonTypeSystem];
    remove.frame = CGRectMake(24 + (w - 40) / 2, 294, (w - 40) / 2, 42);
    [remove setTitle:@"恢复文字" forState:UIControlStateNormal];
    remove.backgroundColor = [UIColor colorWithWhite:0.18 alpha:1];
    [remove setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    remove.layer.cornerRadius = 10;
    [remove addTarget:self action:@selector(removeImage) forControlEvents:UIControlEventTouchUpInside];
    [gPanel addSubview:remove];

    UIButton *close = [UIButton buttonWithType:UIButtonTypeSystem];
    close.frame = CGRectMake(16, h - 58, w - 32, 42);
    [close setTitle:@"完成" forState:UIControlStateNormal];
    [close setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    close.backgroundColor = [UIColor colorWithWhite:0.18 alpha:1];
    close.layer.cornerRadius = 10;
    [close addTarget:self action:@selector(closePanel) forControlEvents:UIControlEventTouchUpInside];
    [gPanel addSubview:close];

    [window addSubview:gPanel];
}
@end

static void InstallButton(void) {
    UIWindow *window = MainWindow();
    if (!window) return;
    if (gButton && gButton.superview == window) {
        [window bringSubviewToFront:gButton];
        return;
    }
    if (!gController) gController = [DCSController new];
    gButton = [UIButton buttonWithType:UIButtonTypeCustom];
    [gButton setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    gButton.titleLabel.font = [UIFont systemFontOfSize:14 weight:UIFontWeightMedium];
    CGRect bounds = window.bounds;
    gButton.center = CGPointMake((bounds).size.width - 44,
                                 (bounds).size.height * 0.42);
    ApplyButtonStyle();
    [gButton addTarget:gController action:@selector(tap:)
      forControlEvents:UIControlEventTouchUpInside];
    [gButton addGestureRecognizer:
        [[UIPanGestureRecognizer alloc] initWithTarget:gController action:@selector(pan:)]];
    UILongPressGestureRecognizer *lp =
        [[UILongPressGestureRecognizer alloc] initWithTarget:gController
                                                      action:@selector(longPress:)];
    lp.minimumPressDuration = 0.5;
    [gButton addGestureRecognizer:lp];
    [window addSubview:gButton];
    if (!gTapInstalled) {
        gTapInstalled = YES;
        UITapGestureRecognizer *wt = [[UITapGestureRecognizer alloc]
            initWithTarget:gController action:@selector(windowTap:)];
        wt.cancelsTouchesInView = NO;
        wt.delegate = gController;
        [window addGestureRecognizer:wt];
    }
}

static void (*orig_viewDidAppear)(id, SEL, BOOL);
static BOOL (*orig_prefersStatusBarHidden)(id, SEL);
static BOOL swizzled_prefersStatusBarHidden(id self, SEL _cmd) {
    if (gCleared) return YES;
    return orig_prefersStatusBarHidden ? orig_prefersStatusBarHidden(self, _cmd) : NO;
}
static id (*orig_childForStatusBarHidden)(id, SEL);
static id swizzled_childForStatusBarHidden(id self, SEL _cmd) {
    if (gCleared) return nil;
    return orig_childForStatusBarHidden ? orig_childForStatusBarHidden(self, _cmd) : nil;
}
static void swizzled_viewDidAppear(id self, SEL _cmd, BOOL animated) {
    if (orig_viewDidAppear) orig_viewDidAppear(self, _cmd, animated);
    dispatch_async(dispatch_get_main_queue(), ^{
        @try {
            InstallButton();
            if (gCleared) ApplyClear();
        } @catch (NSException *e) {
            NSLog(@"[DCS] viewDidAppear %@", e);
        }
    });
}

__attribute__((constructor))
static void DouyinClearScreenInit(void) {
    // 只在抖音宿主里生效（含改后缀的自签包：com.ss.iphone.ugc.Aweme*）
    NSString *bid = [NSBundle mainBundle].bundleIdentifier ?: @"";
    if (![bid hasPrefix:@"com.ss.iphone.ugc.Aweme"]) return;
    // 延迟到抖音主界面稳定后再初始化，避免启动期注入闪退
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.5 * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
        @try {
            static dispatch_once_t once;
            dispatch_once(&once, ^{
                Method m = class_getInstanceMethod([UIViewController class],
                                                   @selector(viewDidAppear:));
                if (m) {
                    orig_viewDidAppear = (void *)method_getImplementation(m);
                    method_setImplementation(m, (IMP)swizzled_viewDidAppear);
                }
                Method sm = class_getInstanceMethod([UIViewController class],
                    @selector(prefersStatusBarHidden));
                if (sm) {
                    orig_prefersStatusBarHidden = (void *)method_getImplementation(sm);
                    method_setImplementation(sm, (IMP)swizzled_prefersStatusBarHidden);
                }
                Method cm = class_getInstanceMethod([UIViewController class],
                    @selector(childForStatusBarHidden));
                if (cm) {
                    orig_childForStatusBarHidden = (void *)method_getImplementation(cm);
                    method_setImplementation(cm, (IMP)swizzled_childForStatusBarHidden);
                }
            });
            InstallButton();
        } @catch (NSException *e) {
            NSLog(@"[DCS] init %@", e);
        }
    });
}
