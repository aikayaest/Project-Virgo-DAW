import { useEffect, useState } from 'react';

export type AppLanguage = 'en' | 'tr';

const LANG_KEY = 'virgo_language';
export const LANGUAGE_CHANGED_EVENT = 'virgo-language-changed';

export function getLanguage(): AppLanguage {
  try {
    return localStorage.getItem(LANG_KEY) === 'tr' ? 'tr' : 'en';
  } catch {
    return 'en';
  }
}

export function setLanguage(lang: AppLanguage): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
    window.dispatchEvent(new Event(LANGUAGE_CHANGED_EVENT));
  } catch {
    // ignore
  }
}

export const TRANSLATIONS = {
  en: {
    // Menus & Title Bar
    menu_file: 'File',
    menu_edit: 'Edit',
    menu_view: 'View',
    menu_help: 'Help',
    menu_sessions: 'Sessions & New Project…',
    menu_save: 'Save Project',
    menu_export: 'Mix Analyzer & Export…',
    menu_open_folder: 'Open Projects Folder',
    menu_settings: 'Studio Settings…',
    menu_exit: 'Exit Virgo Studio',
    menu_undo: 'Undo',
    menu_redo: 'Redo',
    menu_split: 'Split Clip at Playhead',
    menu_duplicate: 'Duplicate Selected Clip',
    menu_prefs: 'Audio & Studio Preferences…',
    menu_switch_play: 'Switch to Play Mode',
    menu_switch_pro: 'Switch to Pro Studio',
    menu_show_inspector: 'Show Right Inspector',
    menu_hide_inspector: 'Hide Right Inspector',
    menu_zoom_in: 'Zoom In UI',
    menu_zoom_out: 'Zoom Out UI',
    menu_zoom_reset: 'Reset UI Zoom',
    menu_devtools: 'Toggle Developer Tools',
    menu_tour: 'Interactive Spotlight Tour',
    menu_guidebook: 'Virgo Studio Guidebook',
    menu_audio_settings: 'Audio Devices & Settings…',
    settings_btn: 'Settings',
    update_btn: 'Update',

    // Loading & Tabs
    loading_dsp: 'Starting Pure-Rust WASAPI & Studio DSP Engine…',
    tab_piano_roll: 'Piano Roll (MIDI)',
    tab_step_seq: 'Step Sequencer',
    tab_mixer: 'Console Mixer & FX',
    tab_vocal_studio: 'Vocaloid & AI Voices',
    tab_sfx_library: 'SFX Library',
    shortcut_hint: 'Space: Play · Ctrl+B: Split · Ctrl+D: Dup · Ctrl+Z/Y: Undo/Redo · Ctrl+S: Save · F1: Guide',

    // Transport Bar
    play_mode: 'Play Mode',
    pro_studio: 'Pro Studio',
    session_btn: 'Session',
    save_btn: 'Save',
    tap_tempo: 'Tap',
    tap_tempo_title: 'Tap repeatedly in rhythm to set BPM automatically',
    typing_piano: 'Keys',
    typing_piano_title: 'Play your selected MIDI/SoundFont track live with your computer keyboard (Z–M, Q–U) or USB MIDI!',
    mix_export: 'Mix / Export',
    guidebook_btn: 'Guide',
    metronome_title: 'Toggle Metronome Click (C)',
    loop_title: 'Toggle Loop Region (L)',

    // Settings Modal
    settings_title: 'Virgo Studio · Studio Settings',
    settings_tab_audio: 'Audio & Devices',
    settings_tab_general: 'General & Display',
    settings_tab_keybinds: 'Keybinds',
    settings_tab_appearance: 'Appearance',
    settings_tab_about: 'About & Updates',
    settings_language: 'App Language / Uygulama Dili',
    settings_language_desc: 'Switch the entire Virgo Studio interface and Guidebook between English and Türkçe.',
    settings_ui_scale: 'Interface Scale / UI Zoom',
    settings_ui_scale_desc: 'Calibrate workspace density for 49" ultrawide, 4K, or compact laptop displays.',
    settings_reset: 'Reset',
    settings_hw_section: 'Hardware & Recording',
    settings_media_keys: 'Keyboard Media Keys (Play / Pause / Stop / Skip)',
    settings_media_keys_desc: 'Routes your keyboard hardware media keys to Virgo Studio while focused (never hijacks Spotify/browsers in background).',
    settings_count_in: 'Recording Count-In',
    settings_count_in_desc: 'Bars of metronome count-in before microphone capture starts.',
    settings_autosave: 'Auto-Save Session Changes',
    settings_autosave_desc: 'Automatically persist project edits to your local projects folder.',
    settings_new_session_defaults: 'New Session Defaults',
    settings_default_blank: 'Default to Blank Canvas (0 tracks)',
    settings_export_defaults: 'Default Mastering Export',
    settings_audio_format: 'Audio Format',
    settings_lufs_target: 'Loudness Target (LUFS)',
    settings_saved_auto: 'Preferences saved automatically',

    // Play Mode (Redesigned 4 Modes)
    pm_play_jam: 'PLAY LOOP',
    pm_stop_jam: 'STOP LOOP',
    pm_surprise: 'Surprise Me!',
    pm_walkthrough: 'Walkthrough',
    pm_save_timeline: 'Save to Pro Studio',
    pm_mode_pads: 'Beat & Chord Pads',
    pm_mode_pads_desc: 'Tap 16 glowing pads or use keys 1–4, Q–R, A–F, Z–V to jam live drums, bass & chords!',
    pm_mode_piano: 'Live Scale Piano',
    pm_mode_piano_desc: 'Play a real 2-octave keyboard with Scale Guide highlights — click or type Z–M / Q–U!',
    pm_mode_melody: 'Melody & Beat Painter',
    pm_mode_melody_desc: 'Paint colorful blocks to draw melodies & beats — every row stays in key so wrong notes are impossible!',
    pm_mode_mixer: 'Band Loop Mixer',
    pm_mode_mixer_desc: 'Turn Drums, Bass, Chords, Arp & Melody ON/OFF and switch grooves A / B / C like a live DJ!',
    pm_clear_melody: 'Clear Melody',
    pm_clear_beat: 'Clear Beat',
    pm_scale_only: 'Highlight Scale Keys',
    pm_octave: 'Octave',
    pm_instrument: 'Instrument',
    pm_chord_prog: 'Chord Progression',
    pm_drum_kit: 'Drum Kit',
    pm_chord_sound: 'Chords Sound',
    pm_bass_sound: 'Bass Sound',
    pm_melody_sound: 'Melody Sound',

    // Piano Roll
    pr_quantize: 'Quantize',
    pr_quantize_title: 'Snap all notes cleanly to the active Snap grid (Q)',
    pr_velocity_lane: 'Velocity (Note Loudness)',

    // Sessions Modal
    sess_title: 'Virgo Studio · Session Details, New Session & Saved Projects',
    sess_current: 'Current Session Details',
    sess_create: 'Create New Session',
    sess_blank_canvas: 'Start Blank Canvas (0 tracks — build completely from scratch)',
    sess_create_btn: 'Create Session',
    sess_saved: 'Saved Projects',
    sess_save_details: 'Save Session Details',

    // Guidebook
    guide_title: 'Virgo Studio · Beginner Music Guidebook',
    guide_search: 'Search any term, shortcut, or beginner lesson…',
  },
  tr: {
    // Menus & Title Bar
    menu_file: 'Dosya',
    menu_edit: 'Düzenle',
    menu_view: 'Görünüm',
    menu_help: 'Yardım',
    menu_sessions: 'Oturumlar & Yeni Proje…',
    menu_save: 'Projeyi Kaydet',
    menu_export: 'Mix Analiz & Dışa Aktar…',
    menu_open_folder: 'Projeler Klasörünü Aç',
    menu_settings: 'Stüdyo Ayarları…',
    menu_exit: 'Virgo Studio Çıkış',
    menu_undo: 'Geri Al',
    menu_redo: 'İleri Al',
    menu_split: 'Klibi İmleçten Böl',
    menu_duplicate: 'Seçili Klibi Çoğalt',
    menu_prefs: 'Ses & Stüdyo Tercihleri…',
    menu_switch_play: 'Oyun Moduna Geç (Play Mode)',
    menu_switch_pro: 'Pro Stüdyoya Geç',
    menu_show_inspector: 'Sağ Denetleyiciyi Göster',
    menu_hide_inspector: 'Sağ Denetleyiciyi Gizle',
    menu_zoom_in: 'Arayüzü Yakınlaştır',
    menu_zoom_out: 'Arayüzü Uzaklaştır',
    menu_zoom_reset: 'Yakınlaştırmayı Sıfırla',
    menu_devtools: 'Geliştirici Araçları',
    menu_tour: 'Etkileşimli Rehber Turu',
    menu_guidebook: 'Virgo Studio Rehber Kitabı',
    menu_audio_settings: 'Ses Aygıtları & Ayarlar…',
    settings_btn: 'Ayarlar',
    update_btn: 'Güncelle',

    // Loading & Tabs
    loading_dsp: 'Saf Rust WASAPI ve Stüdyo DSP Motoru başlatılıyor…',
    tab_piano_roll: 'Piano Roll (MIDI)',
    tab_step_seq: 'Adım Sıralayıcı (Davul)',
    tab_mixer: 'Mikser & Efektler',
    tab_vocal_studio: 'Vokal & CHiAKi Stüdyo',
    tab_sfx_library: 'Ses Efektleri (SFX)',
    shortcut_hint: 'Space: Oynat · Ctrl+B: Böl · Ctrl+D: Çoğalt · Ctrl+Z/Y: Geri/İleri · Ctrl+S: Kaydet · F1: Rehber',

    // Transport Bar
    play_mode: 'Play Mode',
    pro_studio: 'Pro Studio',
    session_btn: 'Oturum',
    save_btn: 'Kaydet',
    tap_tempo: 'Tempo',
    tap_tempo_title: 'BPM hızını otomatik bulmak için ritimle birkaç kez tıkla',
    typing_piano: 'Klavye',
    typing_piano_title: 'Seçili MIDI/SoundFont enstrümanını bilgisayar klavyesiyle (Z–M, Q–U) veya USB MIDI ile canlı çal!',
    mix_export: 'Mix / Dışa Aktar',
    guidebook_btn: 'Rehber',
    metronome_title: 'Metronom Tık Sesini Aç/Kapat (C)',
    loop_title: 'Döngü (Loop) Modunu Aç/Kapat (L)',

    // Settings Modal
    settings_title: 'Virgo Studio · Stüdyo Ayarları',
    settings_tab_audio: 'Ses & Aygıtlar',
    settings_tab_general: 'Genel & Görünüm',
    settings_tab_keybinds: 'Kısayollar',
    settings_tab_appearance: 'Tema & Görünüm',
    settings_tab_about: 'Hakkında & Güncelleme',
    settings_language: 'Uygulama Dili / App Language',
    settings_language_desc: 'Tüm Virgo Studio arayüzünü ve başlangıç rehberini Türkçe veya İngilizce yap.',
    settings_ui_scale: 'Arayüz Ölçeği / Yakınlaştırma',
    settings_ui_scale_desc: '49" geniş ekran, 4K veya dizüstü ekranlar için arayüz boyutunu ayarla.',
    settings_reset: 'Sıfırla',
    settings_hw_section: 'Donanım & Kayıt',
    settings_media_keys: 'Klavye Medya Tuşları (Oynat / Duraklat / Durdur)',
    settings_media_keys_desc: 'Virgo Studio odaktayken klavyendeki medya tuşlarını kullanır (arka planda Spotify/tarayıcıyı etkilemez).',
    settings_count_in: 'Kayıt Ön Sayımı (Count-In)',
    settings_count_in_desc: 'Mikrofon kaydı başlamadan önce kaç ölçü metronom sayılacağını seç.',
    settings_autosave: 'Değişiklikleri Otomatik Kaydet',
    settings_autosave_desc: 'Proje düzenlemelerini yerel projeler klasörüne otomatik kaydeder.',
    settings_new_session_defaults: 'Yeni Oturum Varsayılanları',
    settings_default_blank: 'Varsayılan olarak Boş Tuval (0 kanal) aç',
    settings_export_defaults: 'Varsayılan Mastering & Dışa Aktarım',
    settings_audio_format: 'Ses Formatı',
    settings_lufs_target: 'Ses Yüksekliği Hedefi (LUFS)',
    settings_saved_auto: 'Tercihler otomatik kaydedildi',

    // Play Mode (Redesigned 4 Modes)
    pm_play_jam: 'DÖNGÜYÜ BAŞLAT',
    pm_stop_jam: 'DURDUR',
    pm_surprise: 'Sürpriz Yap!',
    pm_walkthrough: 'Rehber Tur',
    pm_save_timeline: 'Pro Stüdyoya Aktar',
    pm_mode_pads: 'Ritim & Akor Padleri',
    pm_mode_pads_desc: '16 ışıklı pade tıkla veya 1–4, Q–R, A–F, Z–V tuşlarıyla canlı davul, bas ve akor çal!',
    pm_mode_piano: 'Canlı Piyano Klavyesi',
    pm_mode_piano_desc: 'Gam (Scale) rehberli 2 oktav canlı piyano — fareyle tıkla ya da Z–M / Q–U tuşlarıyla çal!',
    pm_mode_melody: 'Melodi & Ritim Boyama',
    pm_mode_melody_desc: 'Renkli kutulara tıklayarak melodi ve ritim çiz — tüm satırlar gama kilitli, yanlış nota imkansız!',
    pm_mode_mixer: 'Grup Döngü Mikseri',
    pm_mode_mixer_desc: 'Davul, Bas, Akor, Arpej ve Melodiyi aç/kapat; canlı DJ gibi A / B / C ritimleri arasında geçiş yap!',
    pm_clear_melody: 'Melodiyi Temizle',
    pm_clear_beat: 'Ritmi Temizle',
    pm_scale_only: 'Gam Notalarını Vurgula',
    pm_octave: 'Oktav',
    pm_instrument: 'Enstrüman',
    pm_chord_prog: 'Akor Yürüyüşü',
    pm_drum_kit: 'Davul Seti',
    pm_chord_sound: 'Akor Sesi',
    pm_bass_sound: 'Bas Sesi',
    pm_melody_sound: 'Melodi Sesi',

    // Piano Roll
    pr_quantize: 'Hizala (Quantize)',
    pr_quantize_title: 'Tüm notaları seçili ızgaraya (Snap) tam oturt (Q)',
    pr_velocity_lane: 'Şiddet (Velocity / Nota Gücü)',

    // Sessions Modal
    sess_title: 'Virgo Studio · Oturum Bilgileri, Yeni Proje & Kayıtlı Projeler',
    sess_current: 'Mevcut Oturum Bilgileri',
    sess_create: 'Yeni Oturum Oluştur',
    sess_blank_canvas: 'Boş Tuval ile Başla (0 kanal — sıfırdan kendin kur)',
    sess_create_btn: 'Oturumu Oluştur',
    sess_saved: 'Kayıtlı Projeler',
    sess_save_details: 'Oturum Bilgilerini Kaydet',

    // Guidebook
    guide_title: 'Virgo Studio · Başlangıç Müzik Rehberi',
    guide_search: 'Terim, kısayol veya başlangıç dersi ara…',
  },
} as const;

export type TranslationKey = keyof typeof TRANSLATIONS.en;

export function useI18n() {
  const [lang, setLangState] = useState<AppLanguage>(() => getLanguage());

  useEffect(() => {
    const sync = () => setLangState(getLanguage());
    window.addEventListener(LANGUAGE_CHANGED_EVENT, sync);
    return () => window.removeEventListener(LANGUAGE_CHANGED_EVENT, sync);
  }, []);

  const t = (key: TranslationKey): string => TRANSLATIONS[lang][key] || TRANSLATIONS.en[key] || key;

  return {
    lang,
    setLang: (next: AppLanguage) => {
      setLanguage(next);
      setLangState(next);
    },
    t,
  };
}
