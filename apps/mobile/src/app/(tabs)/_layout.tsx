import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { tabScreenOptions } from '@/navigation/options';
import { TABS } from '@/navigation/tabs';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={tabScreenOptions}>
      {TABS.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            headerShown: tab.headerShown,
            tabBarButtonTestID: `tab-${tab.name}`,
            tabBarAccessibilityLabel: tab.title,
            tabBarIcon: ({ color, size, focused }) => (
              <Ionicons name={focused ? tab.iconActive : tab.icon} size={size} color={String(color)} />
            ),
          }}
        />
      ))}
    </Tabs>
  );
}
