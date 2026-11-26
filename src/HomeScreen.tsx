import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { configHint, type AppConfig } from './config';
import { BigButton, colors } from './ui';

export interface JoinParams {
  room: string;
}

interface Props {
  config: AppConfig;
  onOpen: (host: boolean, params: JoinParams) => void;
}

export function HomeScreen({ config, onOpen }: Props) {
  const [room, setRoom] = useState(config.room);

  const open = (host: boolean) => {
    if (!room.trim()) {
      Alert.alert('Enter a room.');
      return;
    }
    onOpen(host, { room: room.trim() });
  };

  const hint = configHint(config);
  return (
    <SafeAreaView style={styles.root}>
      <Text style={styles.title}>Nosmai × WebRTC</Text>
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Text style={styles.label}>Room (one host and one viewer)</Text>
        <TextInput style={styles.input} value={room} onChangeText={setRoom} autoCapitalize="none" />
        <Text style={styles.small}>Signalling relay: {config.signalingUrl || '-'}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
        <View style={styles.buttons}>
          <BigButton label="Host (Nosmai filters → WebRTC)" onPress={() => open(true)} />
          <BigButton label="Viewer" outline onPress={() => open(false)} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  title: { color: '#fff', fontSize: 20, fontWeight: '600', padding: 16 },
  form: { padding: 16, gap: 8 },
  label: { color: '#9AA4B2', fontSize: 12, marginTop: 8 },
  input: { borderWidth: 1, borderColor: '#3A414D', borderRadius: 8, color: '#fff', paddingHorizontal: 12, height: 46 },
  small: { color: '#9AA4B2', fontSize: 12, marginTop: 8 },
  hint: { color: colors.warn, fontSize: 12 },
  buttons: { gap: 12, marginTop: 24 },
});
