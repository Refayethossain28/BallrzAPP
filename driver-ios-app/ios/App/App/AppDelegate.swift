import UIKit
import Capacitor

// ApexVIP Driver — Capacitor shell around https://apexvip.uk/apexvip-driver.html.
// Background location comes from the BackgroundGeolocation plugin (registered by
// `cap sync`); Info.plist carries the location permission text and the
// `location` background mode it needs. Nothing else native lives here yet.
@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // The plugin picks the best GPS accuracy while the phone is charging,
        // which it reads from the battery state.
        UIDevice.current.isBatteryMonitoringEnabled = true
        return true
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Keep this call so the App plugin can report app URL opens.
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Launched with an activity, including Universal Links.
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}
