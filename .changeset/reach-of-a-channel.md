---
"@mark1russell7/alerts": minor
---

The configuration has the new optional field `channelReach`: `person` or `machine` for each channel. A channel with no entry counts as a channel of a person. A stuck channel that reaches only a machine does not stop the success pings to the check that the copies share. The health payload `alerts-health/8` adds the `reach` of each channel and its `overdue` sends, with the age of the oldest in words. The new exports are `channelReach`, `machineChannels`, `showsPerson`, `channelReachProblems`, `CHANNEL_REACHES`, `ChannelReach`, `ChannelReachConfig`, `ChannelOverdue`, `channelReachConfigSchema` and `channelOverdueSchema`.
