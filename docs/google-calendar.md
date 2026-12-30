# Your own Google client

Cairn talks to Google Calendar directly from your PC, with nobody's server in between. Google wants to know which app is asking, so your Cairn needs a client ID and a client secret from Google. They're free, and Google asks for no payment details.

Use the Google account you like. It doesn't have to be the one with your calendar.

1. **Make a project.** Open [Google Cloud](https://console.cloud.google.com/projectcreate), name it Cairn and choose **Create**. Make sure it's the project chosen at the top of the page from here on.
2. **Turn on the calendar.** Open [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) and choose **Enable**.
3. **Say what the app is.** Open [Google Auth Platform](https://console.cloud.google.com/auth/overview) and choose **Get started**. The name is Cairn, the email addresses are yours, and the audience is **External**.
4. **Keep the sign-in from expiring.** Under **Audience**, choose **Publish app**. Otherwise Google ends the sign-in every 7 days. This publishes nothing of yours, and there's no need to have the app verified. If Google asks for a home page and a privacy policy first, enter `https://github.com/shray-sharma/cairn` for both, under **Branding**.
5. **Make the client.** Under **Clients**, choose **Create client**, then **Desktop app**. Google shows the client ID and the client secret. It shows the secret only once, so keep that page open.
6. **Enter both in Cairn**, on the PC it's installed on: Settings > Calendar. Then choose **Connect**.

When you connect, Google warns that it hasn't verified the app. That's your own app from step 3. Cairn shows what to choose.

## Good to know

- **The secret isn't a password.** It only says which app is asking, and opens nobody's calendar. The sign-in does that, and it stays on your PC.
- **Both are kept on your PC**, in Cairn's own data folder, and stay through updates.
- **To enter another client**, disconnect the calendar first. Then Settings > Calendar has **Change**.
- **"Access blocked" or "invalid_client"** at Google: the client ID or the secret has a typo, or the client was deleted. Enter them again.
