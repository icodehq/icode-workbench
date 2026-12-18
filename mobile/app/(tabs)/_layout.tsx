import { Tabs } from 'expo-router/js-tabs'
import { Inbox, Server, Settings } from 'lucide-react-native'
import { StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useInbox } from '../../src/fleet/InboxProvider'
import { useTheme } from '../../src/theme/ThemeProvider'

export default function TabsLayout() {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { items } = useInbox()
  const needsYou = items.filter((item) => item.tone !== 'success').length
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.text,
        tabBarInactiveTintColor: theme.muted,
        tabBarStyle: {
          // 58pt gives the 28pt icon, 2pt gap and 14pt label room to breathe
          // inside the default 5pt item padding without flex-shrinking labels.
          height: 58 + insets.bottom,
          paddingTop: 1,
          paddingBottom: insets.bottom,
          backgroundColor: theme.canvas,
          borderTopColor: theme.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          elevation: 0,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          lineHeight: 14,
          marginTop: 2,
          fontWeight: '600',
        },
        sceneStyle: { backgroundColor: theme.canvas },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Inbox',
          tabBarIcon: ({ color }) => <Inbox size={22} color={color} />,
          tabBarBadge: needsYou > 0 ? needsYou : undefined,
          tabBarBadgeStyle: {
            backgroundColor: theme.orange,
            color: theme.onAccent,
            fontSize: 10,
            fontWeight: '700',
          },
        }}
      />
      <Tabs.Screen
        name="hosts"
        options={{
          title: 'Hosts',
          tabBarIcon: ({ color }) => <Server size={22} color={color} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color }) => <Settings size={22} color={color} />,
        }}
      />
    </Tabs>
  )
}
