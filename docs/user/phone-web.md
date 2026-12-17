# Use T3ther on your phone

Open your T3ther server in Safari on iPhone or Chrome on Android to use bots, Work mode, plugins, and the Library from your phone. Keep the host awake and T3ther running.

## Open T3ther and pair

1. Use your server's local network address while you're on the same network, or its Tailscale HTTPS address from a phone connected to your tailnet. See [Remote access](./remote-access.md#pair-over-a-lan-or-private-network) to set up either route.
2. Create a one-time pairing link in **Settings > Sharing & access** on the host, or use the **Pairing URL** printed by `t3 pair` if you run T3ther from the command line. Open the link in your phone's browser if it points to your server's address. You can also choose **Copy code only**, open the server address yourself, then paste the code into **Pairing token** and tap **Continue**.

`app.t3.codes` is the official T3 Code web app. Signing in there with T3 Connect gives that app access to your threads. Bots, Work mode, plugins, and the Library are in the web app served by your own T3ther server. If your pairing link opens `app.t3.codes`, use the code with your server's address instead.

## Add T3ther to your Home Screen

Open your T3ther server's main page first.

- **iPhone:** In Safari, tap **Share > Add to Home Screen**. Turn on **Open as Web App** if Safari offers it, then tap **Add**. [Apple's Safari guide](https://support.apple.com/guide/iphone/iphea86e5236/ios)
- **Android:** In Chrome, open the three-dot menu and choose **Add to Home screen**, **Install app**, or **Install and create shortcut**, depending on what Chrome shows. [Google's Chrome guide](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid)

## Work on a smaller screen

On narrow screens, thread side panels open full width with a **Back** button to return to the thread. HTML page previews open full screen on phones.

To dictate, open T3ther at an HTTPS address such as your Tailscale HTTPS address. Choose a destination under **Settings > Voice > Transcribe with**, then tap the composer's microphone and grant access when prompted. A plain HTTP address on your local network can open T3ther. Switch to HTTPS to use the microphone. See [Voice input](./voice-input.md) for setup.

## Troubleshooting

- **The pairing link expired or was already used.** Create a fresh link or code on the host.
- **Safari zooms when you tap a field or cuts off the page when the keyboard opens.** Update T3ther on the host to pick up the phone layout fixes, then reload the page.
