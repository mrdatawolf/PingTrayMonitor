import React, { useState, useEffect, useRef } from 'react';
import mqtt from 'mqtt';
import { Form, Input, InputNumber, Button, Divider, message, Select, Switch, Segmented, AutoComplete } from 'antd';
import { SaveOutlined, PlusOutlined, DeleteOutlined, MoonOutlined, SunOutlined, ApiOutlined } from '@ant-design/icons';
import { useSettingsStore, useMonitorStore } from '../store';
import { getColors } from '../theme';
import { buildConnectionUrl } from '../lib/mqttClient';
import * as runtime from '../lib/runtime';

export default function Settings({ onSaved }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [autostart, setAutostartState] = useState(false);
  const [autostartLoading, setAutostartLoading] = useState(false);
  const [lcd, setLcdState] = useState(runtime.NO_LCD);
  const [lcdChecking, setLcdChecking] = useState(false);
  const [lcdPorts, setLcdPorts] = useState([]);
  const [portDraft, setPortDraft] = useState(null); // while it's being typed
  const lcdBusy = useRef(false);
  const [historyTrim, setHistoryTrim] = useState(false);
  const setStoreSettings = useSettingsStore((s) => s.setSettings);
  const storeSettings = useSettingsStore((s) => s);
  const mode = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const c = getColors(mode);
  const isElectron = runtime.isElectron;

  // Known "connections" subjects, offered as reachability choices per source.
  const items = useMonitorStore((s) => s.items);
  const subjectOptions = [...new Map(
    Object.values(items)
      .filter((i) => i.messageType === 'connections_status' && i.payload?.subjectId)
      .map((i) => [i.payload.subjectId, { value: i.payload.subjectId, label: i.payload.subjectLabel || i.payload.subjectId }]),
  ).values()].sort((a, b) => a.label.localeCompare(b.label));

  useEffect(() => {
    runtime.getAutostart().then(setAutostartState);
  }, []);

  useEffect(() => { runtime.getHistoryTrim().then(setHistoryTrim); }, []);

  // Its status changes by itself, as the display is found or unplugged.
  useEffect(() => {
    if (!isElectron) return undefined;
    const refresh = () => runtime.getLcd().then(setLcdState);
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [isElectron]);

  // Both of these wait for the display to answer, which takes a few seconds.
  async function changeLcd(change) {
    if (lcdBusy.current) return;
    lcdBusy.current = true;
    setLcdChecking(true);
    try {
      setLcdState(await change());
    } finally {
      lcdBusy.current = false;
      setLcdChecking(false);
      setPortDraft(null);
    }
  }

  function changeLcdPort(port) {
    if (port.trim() === lcd.port) setPortDraft(null);
    else changeLcd(() => runtime.setLcdPort(port));
  }

  async function toggleAutostart(checked) {
    setAutostartLoading(true);
    try {
      const result = await runtime.setAutostart(checked);
      setAutostartState(result.enabled);
    } finally {
      setAutostartLoading(false);
    }
  }

  async function changeTheme(value) {
    const result = await runtime.setTheme(value);
    setTheme(result.theme);
  }

  useEffect(() => {
    form.setFieldsValue({
      mqttHost:     storeSettings.mqttHost,
      mqttPort:     storeSettings.mqttPort,
      mqttWsPort:   storeSettings.mqttWsPort,
      mqttWsPath:   storeSettings.mqttWsPath,
      mqttProtocol: storeSettings.mqttProtocol,
      mqttUsername: storeSettings.mqttUsername,
      mqttPassword: storeSettings.mqttPassword,
      sources: (storeSettings.sources || []).map((s) => ({
        label:     s.label,
        sourceKey: `${s.projectId}/${s.systemId}`,
        type:      s.type || 'connection_status',
        reachabilitySubjects: s.reachabilitySubjects || [],
      })),
    });
  }, [storeSettings.mqttHost]);

  async function save(values) {
    const sources = (values.sources || [])
      .filter((s) => s.sourceKey?.trim())
      .map((s, i) => {
        const parts = s.sourceKey.trim().split('/');
        return {
          id:        `source_${Date.now()}_${i}`,
          projectId: parts[0]?.trim() || '',
          systemId:  parts[1]?.trim() || '',
          label:     s.label?.trim() || `Source ${i + 1}`,
          type:      s.type || 'connection_status',
          reachabilitySubjects: s.reachabilitySubjects || [],
        };
      });

    const newSettings = {
      mqttHost:     values.mqttHost,
      mqttPort:     values.mqttPort,
      mqttWsPort:   values.mqttWsPort,
      mqttWsPath:   values.mqttWsPath || '/ws',
      mqttProtocol: isElectron ? (values.mqttProtocol || 'mqtt') : 'wss',
      mqttUsername: values.mqttUsername || '',
      mqttPassword: values.mqttPassword || '',
      sources,
    };

    setSaving(true);
    try {
      const result = await runtime.saveSettings(newSettings);
      if (result.ok) {
        setStoreSettings(newSettings);
        onSaved?.();
      } else {
        message.error(result.error || 'Failed to save');
      }
    } finally {
      setSaving(false);
    }
  }

  function testConnection() {
    const values = form.getFieldsValue();
    const { mqttHost, mqttPort, mqttWsPort, mqttWsPath, mqttUsername, mqttPassword } = values;
    const mqttProtocol = isElectron ? (values.mqttProtocol || 'mqtt') : 'wss';
    const usesWebSocket = mqttProtocol === 'ws' || mqttProtocol === 'wss';

    if (!mqttHost) {
      message.error('Host is required');
      return;
    }
    if (usesWebSocket && !mqttWsPort) {
      message.error('WS port is required');
      return;
    }
    if (!usesWebSocket && !mqttPort) {
      message.error('Port is required');
      return;
    }

    const url = buildConnectionUrl({ mqttHost, mqttPort, mqttWsPort, mqttWsPath, mqttProtocol });

    setTesting(true);
    const opts = { connectTimeout: 5000, reconnectPeriod: 0 };
    if (mqttUsername) {
      opts.username = mqttUsername;
      opts.password = mqttPassword || '';
    }

    const client = mqtt.connect(url, opts);
    let done = false;

    const timer = setTimeout(() => finish(false, 'Timed out waiting for broker'), 6000);

    function finish(ok, detail) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.end(true);
      setTesting(false);
      if (ok) message.success(`Connected via ${url}`);
      else message.error(detail || 'Connection failed');
    }

    client.on('connect', () => finish(true));
    client.on('error', (err) => finish(false, err.message));
  }

  const labelStyle = { color: c.textSecondary, fontSize: 12 };
  const inputStyle = { background: c.inputBg, color: c.textBody, borderColor: c.border };
  const inputAltStyle = { background: c.inputBgAlt, color: c.textBody, borderColor: c.border };

  const sectionHeader = (text) => (
    <div style={{ fontSize: 10, color: c.textTertiary, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>
      {text}
    </div>
  );

  return (
    <div style={{ padding: '16px 20px', overflowY: 'auto', height: '100%' }}>

      {sectionHeader('Application')}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <span style={{ fontSize: 12, color: c.textBody }}>Theme</span>
        <Segmented
          size="small"
          value={mode}
          onChange={changeTheme}
          options={[
            { label: 'Dark',  value: 'dark',  icon: <MoonOutlined /> },
            { label: 'Light', value: 'light', icon: <SunOutlined /> },
          ]}
        />
      </div>
      {isElectron && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <span style={{ fontSize: 12, color: c.textBody }}>Start automatically when you log in</span>
          <Switch checked={autostart} loading={autostartLoading} onChange={toggleAutostart} size="small" />
        </div>
      )}
      {isElectron && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 16 }}>
          <span style={{ fontSize: 12, color: c.textBody }}>
            Start history where recording starts
            <div style={{ fontSize: 11, color: c.textTertiary }}>
              Hides the empty part at the left of the bars, in the History window and on the LCD.
            </div>
          </span>
          <Switch checked={historyTrim} onChange={(on) => runtime.setHistoryTrim(on).then(setHistoryTrim)} size="small" />
        </div>
      )}
      {isElectron && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 16 }}>
          <span style={{ fontSize: 12, color: c.textBody }}>
            Show status on an Arduino LCD
            {lcdChecking && <div style={{ fontSize: 11, color: c.textTertiary }}>Checking the Arduino…</div>}
            {!lcdChecking && lcd.enabled && <div style={{ fontSize: 11, color: c.textTertiary }}>{lcd.status}</div>}
            {!lcdChecking && lcd.problem && (
              <div role="alert" style={{ fontSize: 11 }}>
                <div style={{ color: '#ff4d4f' }}>{lcd.problem.message}</div>
                <div style={{ color: c.textTertiary }}>{lcd.problem.hint}</div>
              </div>
            )}
          </span>
          <Switch checked={lcd.enabled} loading={lcdChecking} onChange={(on) => changeLcd(() => runtime.setLcd(on))} size="small" />
        </div>
      )}
      {isElectron && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 16 }}>
          <span style={{ fontSize: 12, color: c.textBody }}>
            Arduino serial port
            <div style={{ fontSize: 11, color: c.textTertiary }}>Leave empty to find it automatically, or pick or type one.</div>
          </span>
          <AutoComplete
            size="small"
            style={{ width: 200, flex: '0 0 auto' }}
            popupMatchSelectWidth={false}
            placeholder="Automatic"
            aria-label="Arduino serial port"
            allowClear
            disabled={lcdChecking}
            defaultActiveFirstOption={false}
            value={portDraft ?? lcd.port}
            options={lcdPorts.map((p) => ({
              value: p.path,
              label: [p.path, p.isUno ? 'Arduino Uno' : p.name].filter(Boolean).join(' – '),
            }))}
            onFocus={() => runtime.getLcdPorts().then(setLcdPorts)}
            onChange={(value) => setPortDraft(value ?? '')}
            onSelect={changeLcdPort}
            onClear={() => changeLcdPort('')}
            onBlur={() => { if (portDraft !== null) changeLcdPort(portDraft); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
          />
        </div>
      )}
      {isElectron && lcd.enabled && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 16 }}>
          <span style={{ fontSize: 12, color: c.textBody }}>
            LCD shows
            <div style={{ fontSize: 11, color: c.textTertiary }}>While all is green. Problems always take over.</div>
          </span>
          <Segmented
            size="small"
            value={lcd.view}
            onChange={(view) => runtime.setLcdView(view).then(setLcdState)}
            options={[
              { label: 'Details', value: 'details' },
              { label: 'Both', value: 'both' },
              { label: 'History', value: 'history' },
            ]}
          />
        </div>
      )}
      {isElectron && lcd.enabled && lcd.view !== 'details' && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 16 }}>
          <span style={{ fontSize: 12, color: c.textBody }}>
            LCD history: only below 100% uptime
          </span>
          <Switch checked={lcd.hideFull} onChange={(on) => runtime.setLcdHideFull(on).then(setLcdState)} size="small" />
        </div>
      )}
      <Divider style={{ borderColor: c.borderSubtle, margin: '4px 0 16px' }} />

      <Form form={form} layout="vertical" onFinish={save} size="small">

        {/* Broker */}
        {sectionHeader('MQTT Broker')}

        <div style={{ display: 'flex', gap: 8 }}>
          <Form.Item
            label={<span style={labelStyle}>Host</span>}
            name="mqttHost"
            rules={[{ required: true, message: 'Required' }]}
            style={{ flex: 1 }}
          >
            <Input
              placeholder="192.168.1.100"
              style={inputStyle}
            />
          </Form.Item>
          {isElectron && (
            <Form.Item
              label={<span style={labelStyle}>Protocol</span>}
              name="mqttProtocol"
              initialValue="mqtt"
              style={{ width: 92 }}
            >
              <Select
                style={{ background: c.inputBg }}
                options={[
                  { value: 'mqtt',  label: 'mqtt' },
                  { value: 'mqtts', label: 'mqtts' },
                  { value: 'ws',    label: 'ws' },
                  { value: 'wss',   label: 'wss' },
                ]}
              />
            </Form.Item>
          )}
          <Form.Item
            label={<span style={labelStyle}>Port</span>}
            name="mqttPort"
            rules={[{ required: true }]}
            style={{ width: 80 }}
          >
            <InputNumber
              min={1} max={65535}
              style={{ width: '100%', ...inputStyle }}
            />
          </Form.Item>
          <Form.Item
            label={<span style={labelStyle}>WS Port</span>}
            name="mqttWsPort"
            rules={[{ required: true }]}
            style={{ width: 80 }}
          >
            <InputNumber
              min={1} max={65535}
              style={{ width: '100%', ...inputStyle }}
            />
          </Form.Item>
          <Form.Item
            label={<span style={labelStyle}>WS Path</span>}
            name="mqttWsPath"
            style={{ width: 70 }}
          >
            <Input
              placeholder="/ws"
              style={inputStyle}
            />
          </Form.Item>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <Form.Item
            label={<span style={labelStyle}>Username</span>}
            name="mqttUsername"
            style={{ flex: 1 }}
          >
            <Input
              placeholder="(none)"
              style={inputStyle}
            />
          </Form.Item>
          <Form.Item
            label={<span style={labelStyle}>Password</span>}
            name="mqttPassword"
            style={{ flex: 1 }}
          >
            <Input.Password
              placeholder="(none)"
              style={inputStyle}
            />
          </Form.Item>
        </div>

        <Divider style={{ borderColor: c.borderSubtle, margin: '4px 0 16px' }} />

        {/* Sources */}
        {sectionHeader('Sources')}
        <div style={{ fontSize: 11, color: c.textTertiary, marginBottom: 12 }}>
          Each source key is <code style={{ background: c.codeBg, padding: '0 4px', borderRadius: 3, color: c.textSecondary }}>projectId/systemId</code>.
          Subscribes to <code style={{ background: c.codeBg, padding: '0 4px', borderRadius: 3, color: c.textSecondary }}>.../status</code> and <code style={{ background: c.codeBg, padding: '0 4px', borderRadius: 3, color: c.textSecondary }}>.../checks/+</code>.
        </div>

        <Form.List
          name="sources"
          rules={[
            {
              validator: async (_, sources) => {
                const hasSource = (sources || []).some((s) => s?.sourceKey?.trim());
                if (!hasSource) {
                  return Promise.reject(new Error('Add at least one Process Status or Connection Status source'));
                }
              },
            },
          ]}
        >
          {(fields, { add, remove }, { errors }) => (
            <>
              {fields.map(({ key, name }) => (
                <div key={key} style={{
                  background: c.panelBg, borderRadius: 6, border: `1px solid ${c.borderSubtle}`,
                  padding: '10px 12px 4px', marginBottom: 8,
                }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <Form.Item
                      name={[name, 'label']}
                      label={<span style={labelStyle}>Label</span>}
                      style={{ flex: '0 0 110px', marginBottom: 8 }}
                    >
                      <Input
                        placeholder="Server 1"
                        style={inputAltStyle}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[name, 'sourceKey']}
                      label={<span style={labelStyle}>Source key (projectId/systemId)</span>}
                      rules={[
                        { required: true, message: 'Required' },
                        { pattern: /^[^/]+\/[^/]+$/, message: 'Must be projectId/systemId' },
                      ]}
                      style={{ flex: 1, marginBottom: 8 }}
                    >
                      <Input
                        placeholder="xxxxxxxx-xxxx/yyyyyyyy-yyyy"
                        style={{ ...inputAltStyle, fontFamily: 'monospace', fontSize: 11 }}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[name, 'type']}
                      label={<span style={labelStyle}>Type</span>}
                      initialValue="connection_status"
                      style={{ width: 140, marginBottom: 8 }}
                    >
                      <Select
                        style={{ background: c.inputBgAlt }}
                        options={[
                          { value: 'connection_status', label: 'Connection' },
                          { value: 'process_status',    label: 'Process' },
                        ]}
                      />
                    </Form.Item>
                    <Button
                      type="text"
                      icon={<DeleteOutlined />}
                      onClick={() => remove(name)}
                      style={{ color: c.textTertiary, marginTop: 20 }}
                      size="small"
                    />
                  </div>
                  <Form.Item
                    name={[name, 'reachabilitySubjects']}
                    label={<span style={labelStyle}>Reached via (connections that ping this server's site)</span>}
                    tooltip="If this server's heartbeat stops and these are down from the other locations, the site's internet is treated as down (red). If they're still up, the server is marked as not reporting (brown)."
                    style={{ marginBottom: 8 }}
                  >
                    <Select
                      mode="tags"
                      allowClear
                      placeholder="e.g. vance_fiber_wan"
                      options={subjectOptions}
                      style={{ background: c.inputBgAlt }}
                    />
                  </Form.Item>
                </div>
              ))}

              <Button
                type="dashed"
                onClick={() => add({ label: '', sourceKey: '' })}
                icon={<PlusOutlined />}
                block
                style={{ borderColor: c.border, color: c.textSecondary, background: 'transparent', marginBottom: 8 }}
              >
                Add Source
              </Button>
              <Form.ErrorList errors={errors} />
            </>
          )}
        </Form.List>

        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <Button
            icon={<ApiOutlined />}
            loading={testing}
            onClick={testConnection}
            style={{ flex: '0 0 auto' }}
          >
            Test Connection
          </Button>
          <Form.Item style={{ marginBottom: 0, flex: 1 }}>
            <Button
              type="primary"
              htmlType="submit"
              icon={<SaveOutlined />}
              loading={saving}
              block
            >
              Save & Reconnect
            </Button>
          </Form.Item>
        </div>

      </Form>
    </div>
  );
}
