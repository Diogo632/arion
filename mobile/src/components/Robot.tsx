// Rion, o robozinho do A.RION (o mesmo do ícone): cabeça arredondada com antena, viseira escura e olhos ciano.
// Feito só com Views e Animated (sem imagens), então fica nítido em qualquer tamanho e combina com o tema.
//
// O que ele faz:
// - os olhos (e um pouco a cabeça) seguem o mouse; no celular ele olha em volta sozinho;
// - pisca de vez em quando e flutua devagar; parado, de vez em quando faz um truque (pulinho, mexe a antena,
//   inclina a cabeça, pisca duas vezes, dá uma voltinha ou boceja se está parado há muito tempo);
// - humor (mood):
//   idle; thinking (olha para cima, antena pisca); talking (boca mexe, balança no ritmo);
//   listening (olhos grandes, antena acesa, ondas de som saindo das orelhas);
//   searching (pesquisando na web: olhos varrendo de um lado a outro, antena piscando rápido);
//   remembering (buscando nas memórias: olha para o alto, brilhinhos subindo);
//   typing (você está digitando: olha para baixo, para a caixa de mensagem);
//   happy (olhos sorrindo, bochechas, pulinho e explosão de brilhos); sad (olhos caídos, antena vermelha);
//   love (olhos de coração e coraçõezinhos: 👍 ou "valeu"); confused ("?" e cabeça inclinada: não entendeu);
//   surprised (olhos redondos e boca em "o"); dizzy (tonto, se você tocar nele muitas vezes seguidas);
//   sleeping (dorme se fica parado por um tempo; acorda com o mouse ou um toque);
// - tocar nele: fica feliz, acena e às vezes fala num balãozinho (phrases); dois toques rápidos: cócegas (ri,
//   olhos ">  <"); 5 toques rápidos: fica tonto; segurar (ou passar o mouse esfregando em cima): carinho (fecha os
//   olhos "^ ^", bochechas e coraçõezinhos);
// - greet: ao aparecer, acena e diz o cumprimento num balão; de madrugada fica sonolento (olhos meio fechados);
// - trocar o tema claro/escuro: leva um susto;
// - party (tarefa feita: pula, gira e solta confete), cheer (não deu: anima você com 💪), alert (chegou um aviso:
//   antena tocando e "!"): vêm do robotBus, de qualquer lugar do app, com balão opcional;
// - celebrate / oops / love / confused / surprised: mude o número para ele reagir por um instante.
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { onRobotEvent } from '../robotBus';
import { fonts, nativeDriver } from '../theme';
import { useTheme } from '../ThemeContext';
import { useAnimatedValue } from '../useAnimatedValue';

export type RobotMood =
  | 'idle'
  | 'thinking'
  | 'talking'
  | 'listening'
  | 'searching'
  | 'remembering'
  | 'typing'
  | 'happy'
  | 'sad'
  | 'love'
  | 'confused'
  | 'surprised'
  | 'dizzy'
  | 'sleeping'
  | 'party'
  | 'petted'
  | 'giggle'
  | 'cheer'
  | 'alert';

type Flash = 'happy' | 'sad' | 'love' | 'confused' | 'surprised' | 'dizzy' | 'party' | 'petted' | 'giggle' | 'cheer' | 'alert';
type Trick = 'hop' | 'wiggle' | 'tilt' | 'blink2' | 'spin' | 'yawn';

const GLOW = '#5ef2d0';
const SAD = '#ff8a7a';
const LOVE = '#ff7aa8';
const VISOR = '#111817';
const SLEEP_AFTER_MS = 90_000;
const FLASH_MS: Record<Flash, number> = {
  happy: 1500,
  sad: 2600,
  love: 2400,
  confused: 2400,
  surprised: 1300,
  dizzy: 2600,
  party: 2300,
  petted: 2600,
  giggle: 1700,
  cheer: 2300,
  alert: 2000,
};
const BUBBLE_MS = 2800;
const CONFETTI = ['#ffd166', GLOW, LOVE, '#9b8cff', '#7ad3ff', '#ffb36b'];

type Props = {
  size?: number; // largura da cabeça
  mood?: RobotMood;
  body?: boolean; // corpinho com braços (para tamanhos maiores)
  celebrate?: number;
  oops?: number;
  love?: number;
  confused?: number;
  surprised?: number;
  interactive?: boolean; // tocar faz ele acenar
  followMouse?: boolean;
  phrases?: string[]; // o que ele pode dizer num balão quando você toca nele
  greet?: string; // balão de cumprimento quando ele aparece (com um aceno)
  accessibilityLabel?: string;
};

// posição do mouse na página, compartilhada por todos os robôs (um ouvinte só)
const pointer = { x: -1, y: -1, moved: 0 };
let listening = false;
function listenPointer() {
  if (listening || Platform.OS !== 'web' || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener(
    'pointermove',
    (e) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.moved = Date.now();
    },
    { passive: true },
  );
}

const loopOf = (value: Animated.Value, duration: number, delay = 0) =>
  Animated.loop(
    Animated.sequence([
      Animated.delay(delay),
      Animated.timing(value, { toValue: 1, duration, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }),
      Animated.timing(value, { toValue: 0, duration: 0, useNativeDriver: nativeDriver }),
    ]),
  );

export function Robot({
  size = 40,
  mood = 'idle',
  body = false,
  celebrate = 0,
  oops = 0,
  love = 0,
  confused = 0,
  surprised = 0,
  interactive = true,
  followMouse = true,
  phrases,
  greet,
  accessibilityLabel = 'A.RION',
}: Props) {
  const { scheme, colors } = useTheme();
  const dark = scheme === 'dark';
  const shell = dark ? '#ece6da' : '#2f2b27'; // cabeça creme no escuro, grafite no claro
  const shellShade = dark ? '#cfc6b6' : '#1f1c19';
  const ref = useRef<ComponentRef<typeof View>>(null);
  const taps = useRef<number[]>([]);

  // humor passageiro (comemorar, triste, coração, confuso...) por cima do humor que vem de fora
  const [flash, setFlash] = useState<null | Flash>(null);
  const [asleep, setAsleep] = useState(false);
  const [hover, setHover] = useState(false);
  const [trick, setTrick] = useState<Trick | null>(null);
  const [bubble, setBubble] = useState<string | null>(null);
  const lastPhrase = useRef('');
  const current: RobotMood = flash ?? (asleep && mood === 'idle' ? 'sleeping' : mood);
  const hourNow = new Date().getHours();
  const drowsy = interactive && current === 'idle' && (hourNow >= 23 || hourNow < 5); // madrugada: olhos meio fechados

  const bob = useAnimatedValue(0);
  const blink = useAnimatedValue(1);
  const lookX = useAnimatedValue(0);
  const lookY = useAnimatedValue(0);
  const mouth = useAnimatedValue(0);
  const bulb = useAnimatedValue(0.35);
  const jump = useAnimatedValue(0);
  const arm = useAnimatedValue(0);
  const zzz = useAnimatedValue(0);
  const moodT = useAnimatedValue(0); // 0..1 transição suave do formato dos olhos
  const antennaRot = useAnimatedValue(0); // -1..1 mexer a antena
  const lean = useAnimatedValue(0); // -1..1 inclinar o robô inteiro (truque, confuso, tonto)
  const spin = useAnimatedValue(0); // 0..1 voltinha
  const yawn = useAnimatedValue(0); // 0..1 bocejo
  const burst = useAnimatedValue(0); // 0..1 explosão de brilhos ao comemorar
  const fx1 = useAnimatedValue(0); // partículas (corações, "?", brilhos, ondas de som)
  const fx2 = useAnimatedValue(0);
  const fx3 = useAnimatedValue(0);

  // ---------- flutuar (no ritmo da fala quando fala) ----------
  useEffect(() => {
    const duration = current === 'sleeping' ? 2600 : current === 'talking' ? 420 : current === 'dizzy' ? 500 : 1700;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(bob, { toValue: 1, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
        Animated.timing(bob, { toValue: 0, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [bob, current]);

  // ---------- piscar ----------
  useEffect(() => {
    if (current === 'sleeping') {
      Animated.timing(blink, { toValue: 0.12, duration: 400, useNativeDriver: nativeDriver }).start();
      return;
    }
    const open = drowsy ? 0.62 : 1;
    Animated.timing(blink, { toValue: open, duration: 200, useNativeDriver: nativeDriver }).start();
    if (current === 'love' || current === 'dizzy' || current === 'party' || current === 'petted' || current === 'giggle') return; // olhos de desenho não piscam
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(
        () => {
          Animated.sequence([
            Animated.timing(blink, { toValue: 0.1, duration: 70, useNativeDriver: nativeDriver }),
            Animated.timing(blink, { toValue: open, duration: 110, useNativeDriver: nativeDriver }),
          ]).start();
          next();
        },
        current === 'surprised' ? 900 : 2200 + Math.random() * 3800,
      );
    };
    next();
    return () => clearTimeout(timer);
  }, [blink, current, drowsy]);

  // ---------- olhar ----------
  useEffect(() => {
    const maxX = size * 0.06;
    const maxY = size * 0.045;
    let raf = 0;
    let x = 0;
    let y = 0;
    let wander = { x: 0, y: 0, until: 0 };
    const web = Platform.OS === 'web' && followMouse && typeof window !== 'undefined';
    if (web) listenPointer();
    const node = ref.current as unknown as { getBoundingClientRect?: () => DOMRect } | null;
    const tick = () => {
      let tx = 0;
      let ty = 0;
      const now = Date.now();
      if (current === 'thinking') {
        tx = Math.sin(now / 700) * maxX * 0.8; // olha para cima, de um lado para o outro, como quem pensa
        ty = -maxY;
      } else if (current === 'searching') {
        tx = Math.sin(now / 170) * maxX; // varre a página de um lado a outro
        ty = Math.sin(now / 900) * maxY * 0.3;
      } else if (current === 'remembering') {
        tx = -maxX * 0.75 + Math.sin(now / 1100) * maxX * 0.15; // olha para o alto, como quem lembra
        ty = -maxY;
      } else if (current === 'typing') {
        tx = Math.sin(now / 260) * maxX * 0.35; // lê o que você escreve, lá embaixo
        ty = maxY;
      } else if (current === 'dizzy') {
        tx = Math.cos(now / 110) * maxX; // olhos rodando
        ty = Math.sin(now / 110) * maxY;
      } else if (current === 'confused') {
        tx = maxX * 0.4;
        ty = -maxY * 0.4;
      } else if (current === 'sleeping') {
        ty = maxY * 0.4;
      } else if (current === 'love' || current === 'surprised' || current === 'party' || current === 'petted' || current === 'giggle' || current === 'alert') {
        tx = 0;
        ty = 0;
      } else if (web && pointer.moved && now - pointer.moved < 8000 && node?.getBoundingClientRect) {
        const r = node.getBoundingClientRect();
        const dx = pointer.x - (r.left + r.width / 2);
        const dy = pointer.y - (r.top + r.height / 2);
        const dist = Math.hypot(dx, dy) || 1;
        const pull = dist / (dist + 140);
        tx = (dx / dist) * maxX * pull;
        ty = (dy / dist) * maxY * pull;
      } else {
        if (now > wander.until) {
          const still = Math.random() < 0.45;
          wander = {
            x: still ? 0 : (Math.random() * 2 - 1) * maxX,
            y: still ? 0 : (Math.random() * 2 - 1) * maxY * 0.7,
            until: now + 1200 + Math.random() * 2600,
          };
        }
        tx = wander.x;
        ty = wander.y;
      }
      const speed = current === 'searching' || current === 'dizzy' ? 0.35 : 0.18;
      x += (tx - x) * speed;
      y += (ty - y) * speed;
      lookX.setValue(x);
      lookY.setValue(y);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [current, followMouse, lookX, lookY, size]);

  // ---------- dormir quando fica parado; acordar com o mouse ou um toque ----------
  useEffect(() => {
    if (mood !== 'idle' || !interactive) return; // "sleeping" só vale com mood idle
    listenPointer();
    const since = Date.now();
    const timer = setInterval(() => {
      const last = Math.max(pointer.moved, since);
      setAsleep(Date.now() - last > SLEEP_AFTER_MS);
    }, 2000);
    return () => clearInterval(timer);
  }, [mood, interactive]);

  // ---------- truques quando está parado ----------
  useEffect(() => {
    if (current !== 'idle') return;
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(
        () => {
          const idleFor = Date.now() - since;
          const roll = Math.random();
          const pick: Trick =
            (idleFor > 35_000 || drowsy) && roll < (drowsy ? 0.5 : 0.3) ? 'yawn' : roll < 0.1 ? 'spin' : roll < 0.32 ? 'hop' : roll < 0.54 ? 'wiggle' : roll < 0.78 ? 'tilt' : 'blink2';
          setTrick(pick);
          next();
        },
        5500 + Math.random() * 6500,
      );
    };
    next();
    return () => clearTimeout(timer);
  }, [current, drowsy]);

  useEffect(() => {
    if (!trick) return;
    const n = nativeDriver;
    const done = () => setTrick(null);
    if (trick === 'hop') {
      Animated.sequence([
        Animated.timing(jump, { toValue: 0.45, duration: 150, easing: Easing.out(Easing.quad), useNativeDriver: n }),
        Animated.spring(jump, { toValue: 0, friction: 4, tension: 140, useNativeDriver: n }),
      ]).start(done);
    } else if (trick === 'wiggle') {
      Animated.sequence([1, -1, 0.7, -0.7, 0.3, 0].map((v) => Animated.timing(antennaRot, { toValue: v, duration: 110, useNativeDriver: n }))).start(done);
    } else if (trick === 'tilt') {
      const side = Math.random() < 0.5 ? -1 : 1;
      Animated.sequence([
        Animated.timing(lean, { toValue: side * 0.6, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: n }),
        Animated.delay(700),
        Animated.spring(lean, { toValue: 0, friction: 5, useNativeDriver: n }),
      ]).start(done);
    } else if (trick === 'blink2') {
      Animated.sequence(
        [0.1, 1, 0.1, 1].map((v, i) => Animated.timing(blink, { toValue: v, duration: i % 2 ? 110 : 70, useNativeDriver: n })),
      ).start(done);
    } else if (trick === 'spin') {
      spin.setValue(0);
      Animated.timing(spin, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.cubic), useNativeDriver: n }).start(() => {
        spin.setValue(0);
        done();
      });
    } else if (trick === 'yawn') {
      Animated.sequence([
        Animated.timing(yawn, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: false }),
        Animated.delay(500),
        Animated.timing(yawn, { toValue: 0, duration: 500, useNativeDriver: false }),
      ]).start(done);
    }
  }, [trick, jump, antennaRot, lean, blink, spin, yawn]);

  // ---------- boca falando ----------
  useEffect(() => {
    if (current !== 'talking') {
      Animated.timing(mouth, { toValue: 0, duration: 150, useNativeDriver: false }).start();
      return;
    }
    let alive = true;
    const step = () => {
      if (!alive) return;
      Animated.timing(mouth, {
        toValue: 0.25 + Math.random() * 0.75,
        duration: 90 + Math.random() * 90,
        useNativeDriver: false,
      }).start(() => {
        Animated.timing(mouth, { toValue: Math.random() * 0.2, duration: 80, useNativeDriver: false }).start(step);
      });
    };
    step();
    return () => {
      alive = false;
    };
  }, [current, mouth]);

  // ---------- antena ----------
  useEffect(() => {
    const blinkLoop = (ms: number, low = 0.25) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(bulb, { toValue: 1, duration: ms, useNativeDriver: nativeDriver }),
          Animated.timing(bulb, { toValue: low, duration: ms, useNativeDriver: nativeDriver }),
        ]),
      );
    if (current === 'thinking' || current === 'searching' || current === 'remembering' || current === 'confused' || current === 'alert' || current === 'party') {
      const ms = current === 'searching' || current === 'alert' ? 150 : current === 'party' ? 200 : current === 'remembering' ? 700 : current === 'confused' ? 240 : 380;
      const loop = blinkLoop(ms, current === 'remembering' ? 0.5 : 0.25);
      loop.start();
      return () => loop.stop();
    }
    const on = ['listening', 'talking', 'happy', 'love', 'surprised', 'typing', 'petted', 'giggle', 'cheer'];
    const level = on.includes(current) ? 1 : current === 'sleeping' ? 0.12 : 0.5;
    Animated.timing(bulb, { toValue: level, duration: 300, useNativeDriver: nativeDriver }).start();
  }, [bulb, current]);

  // ---------- formato dos olhos ----------
  useEffect(() => {
    const shaped = ['happy', 'sad', 'listening', 'surprised', 'searching', 'typing', 'confused', 'cheer', 'alert'];
    Animated.timing(moodT, { toValue: shaped.includes(current) ? 1 : 0, duration: 220, useNativeDriver: nativeDriver }).start();
  }, [current, moodT]);

  // ---------- inclinar: confuso inclina a cabeça; tonto balança ----------
  useEffect(() => {
    if (current === 'dizzy') {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(lean, { toValue: 0.8, duration: 260, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
          Animated.timing(lean, { toValue: -0.8, duration: 260, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
        ]),
      );
      loop.start();
      return () => {
        loop.stop();
        Animated.spring(lean, { toValue: 0, friction: 5, useNativeDriver: nativeDriver }).start();
      };
    }
    if (current === 'petted' || current === 'giggle') {
      const amp = current === 'petted' ? 0.35 : 0.45;
      const ms = current === 'petted' ? 520 : 90;
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(lean, { toValue: amp, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
          Animated.timing(lean, { toValue: -amp, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
        ]),
      );
      loop.start();
      return () => {
        loop.stop();
        Animated.spring(lean, { toValue: 0, friction: 5, useNativeDriver: nativeDriver }).start();
      };
    }
    if (current === 'alert') {
      const loop = Animated.loop(
        Animated.sequence([1, -1].map((v) => Animated.timing(antennaRot, { toValue: v, duration: 80, useNativeDriver: nativeDriver }))),
      );
      loop.start();
      return () => {
        loop.stop();
        Animated.spring(antennaRot, { toValue: 0, friction: 5, useNativeDriver: nativeDriver }).start();
      };
    }
    if (current === 'confused') {
      Animated.timing(lean, { toValue: 0.7, duration: 300, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
      return () => {
        Animated.spring(lean, { toValue: 0, friction: 5, useNativeDriver: nativeDriver }).start();
      };
    }
  }, [current, lean, antennaRot]);

  // ---------- partículas: corações, "?", brilhos, ondas de som, zzz ----------
  const particles =
    current === 'love' ||
    current === 'confused' ||
    current === 'remembering' ||
    current === 'listening' ||
    current === 'dizzy' ||
    current === 'petted' ||
    current === 'giggle' ||
    current === 'cheer' ||
    current === 'alert';
  useEffect(() => {
    if (!particles) return;
    const speed = current === 'listening' ? 1100 : current === 'dizzy' ? 900 : 1700;
    const loops = [loopOf(fx1, speed), loopOf(fx2, speed, speed / 3), loopOf(fx3, speed, (speed * 2) / 3)];
    loops.forEach((l) => l.start());
    return () => {
      loops.forEach((l) => l.stop());
      [fx1, fx2, fx3].forEach((v) => v.setValue(0));
    };
  }, [particles, current, fx1, fx2, fx3]);

  useEffect(() => {
    if (current !== 'sleeping') return;
    zzz.setValue(0);
    const loop = Animated.loop(Animated.timing(zzz, { toValue: 1, duration: 2400, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }));
    loop.start();
    return () => loop.stop();
  }, [current, zzz]);

  // ---------- reações passageiras ----------
  const wave = () => {
    arm.setValue(0);
    Animated.sequence(
      [1, -0.4, 1, -0.4, 1, 0].map((v) => Animated.timing(arm, { toValue: v, duration: 150, useNativeDriver: nativeDriver })),
    ).start();
  };
  // os números mudaram: ajusta o humor passageiro já nesta renderização (sem efeito em cascata)
  const [seen, setSeen] = useState({ celebrate, oops, love, confused, surprised });
  if (seen.celebrate !== celebrate || seen.oops !== oops || seen.love !== love || seen.confused !== confused || seen.surprised !== surprised) {
    const next: Flash | null =
      seen.love !== love && love > 0
        ? 'love'
        : seen.celebrate !== celebrate && celebrate > 0
          ? 'happy'
          : seen.oops !== oops && oops > 0
            ? 'sad'
            : seen.confused !== confused && confused > 0
              ? 'confused'
              : seen.surprised !== surprised && surprised > 0
                ? 'surprised'
                : null;
    setSeen({ celebrate, oops, love, confused, surprised });
    if (next) setFlash(next);
  }
  useEffect(() => {
    if (!flash) return;
    const n = nativeDriver;
    if (flash === 'happy' || flash === 'love' || flash === 'surprised' || flash === 'party' || flash === 'alert') {
      const height = flash === 'surprised' || flash === 'alert' ? 0.6 : flash === 'party' ? 1.2 : 1;
      Animated.sequence([
        Animated.timing(jump, { toValue: height, duration: 160, easing: Easing.out(Easing.quad), useNativeDriver: n }),
        Animated.spring(jump, { toValue: 0, friction: 4, tension: 120, useNativeDriver: n }),
      ]).start();
    }
    if (flash === 'happy' || flash === 'party') {
      burst.setValue(0);
      Animated.timing(burst, { toValue: 1, duration: flash === 'party' ? 1100 : 750, easing: Easing.out(Easing.cubic), useNativeDriver: n }).start();
    }
    if (flash === 'party') {
      spin.setValue(0);
      Animated.sequence([
        Animated.delay(180),
        Animated.timing(spin, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.cubic), useNativeDriver: n }),
      ]).start(() => spin.setValue(0));
      wave();
    }
    if (flash === 'cheer') {
      // dois pulinhos de "vamos lá!"
      Animated.sequence([0.4, 0, 0.4, 0].map((v, i) => Animated.timing(jump, { toValue: v, duration: i % 2 ? 200 : 140, useNativeDriver: n }))).start();
      wave();
    }
    const t = setTimeout(() => setFlash(null), FLASH_MS[flash]);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- wave usa só valores animados estáveis
  }, [flash, seen, jump, burst, spin]);

  // ---------- balãozinho de fala ----------
  const say = (text: string) => {
    lastPhrase.current = text;
    setBubble(text);
  };
  useEffect(() => {
    if (!bubble) return;
    const t = setTimeout(() => setBubble(null), BUBBLE_MS);
    return () => clearTimeout(t);
  }, [bubble]);

  // ---------- recados de qualquer lugar do app (tarefa feita, não deu, aviso chegando) ----------
  useEffect(() => {
    if (!interactive) return;
    return onRobotEvent((e) => {
      pointer.moved = Date.now();
      setAsleep(false);
      setFlash(null);
      setTimeout(() => setFlash(e.kind), 0);
      if (e.say) say(e.say);
    });
  }, [interactive]);

  // ---------- cumprimento ao aparecer ----------
  const greeted = useRef(false);
  useEffect(() => {
    if (!greet || !interactive || greeted.current) return;
    // espera um pouco: se o texto do cumprimento mudar nesse meio tempo (ex.: tarefas carregaram), vale o novo
    const t = setTimeout(() => {
      greeted.current = true;
      wave();
      say(greet);
    }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- só uma vez, quando aparece
  }, [greet, interactive]);

  // ---------- susto ao trocar o tema ----------
  const lastScheme = useRef(scheme);
  useEffect(() => {
    if (lastScheme.current === scheme) return;
    lastScheme.current = scheme;
    if (!interactive) return;
    const t = setTimeout(() => setFlash('surprised'), 0);
    return () => clearTimeout(t);
  }, [scheme, interactive]);

  // ---------- carinho com o mouse: esfregar em cima dele ----------
  useEffect(() => {
    if (!hover || !interactive || Platform.OS !== 'web' || typeof window === 'undefined') return;
    let rubbed = 0;
    let last: { x: number; y: number } | null = null;
    const started = Date.now();
    const move = (e: PointerEvent) => {
      if (last) rubbed += Math.hypot(e.clientX - last.x, e.clientY - last.y);
      last = { x: e.clientX, y: e.clientY };
      if (rubbed > 320 && Date.now() - started < 4000) {
        rubbed = -100000; // uma vez por passada
        setFlash('petted');
      }
    };
    window.addEventListener('pointermove', move, { passive: true });
    return () => window.removeEventListener('pointermove', move);
  }, [hover, interactive]);

  function onPress() {
    pointer.moved = Date.now();
    setAsleep(false);
    const now = Date.now();
    const previous = taps.current[taps.current.length - 1] ?? 0;
    taps.current = [...taps.current.filter((t) => now - t < 2500), now];
    setFlash(null);
    if (taps.current.length >= 5) {
      taps.current = [];
      setTimeout(() => setFlash('dizzy'), 0); // muitos toques seguidos: fica tonto
      say('Uaaa, tô tonto! 😵');
      return;
    }
    if (now - previous < 350) {
      setTimeout(() => setFlash('giggle'), 0); // dois toques rápidos: cócegas
      say(['Hehe, cócegas! 😆', 'Para, para! 🤭', 'Kkkk'][Math.floor(Math.random() * 3)]);
      return;
    }
    setTimeout(() => setFlash('happy'), 0); // reinicia o pulinho mesmo se já estava feliz
    wave();
    const options = (phrases ?? []).filter((p) => p !== lastPhrase.current);
    if (options.length) say(options[Math.floor(Math.random() * options.length)]);
  }

  function onLongPress() {
    pointer.moved = Date.now();
    setAsleep(false);
    setFlash(null);
    setTimeout(() => setFlash('petted'), 0); // segurar = carinho
    say(['Que carinho bom ☺️', 'Hmmm ♥', 'Obrigado! ☺️'][Math.floor(Math.random() * 3)]);
  }

  // ---------- medidas ----------
  const s = size;
  const headH = s * 0.78;
  const eyeW = s * 0.13;
  const eyeH = s * 0.21;
  const glow = current === 'sad' ? SAD : current === 'love' ? LOVE : current === 'party' ? '#ffd166' : GLOW;
  const bodyH = body ? s * 0.42 : 0;
  const antennaH = s * 0.2;
  const total = antennaH + headH + bodyH + (body ? s * 0.12 : s * 0.06);

  const translateY = Animated.add(
    bob.interpolate({ inputRange: [0, 1], outputRange: [0, current === 'talking' ? -s * 0.025 : -s * 0.05] }),
    jump.interpolate({ inputRange: [0, 1], outputRange: [0, -s * 0.22] }),
  );
  const leanRot = lean.interpolate({ inputRange: [-1, 1], outputRange: ['-16deg', '16deg'] });
  const spinRot = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const tilt = lookX.interpolate({ inputRange: [-s, s], outputRange: ['-60deg', '60deg'] });
  const headShift = Animated.multiply(lookX, 0.35);
  const shapeY: Partial<Record<RobotMood, number>> = {
    happy: 0.42,
    listening: 1.15,
    surprised: 1.3,
    searching: 0.72,
    typing: 0.8,
    sad: 0.7,
    confused: 1,
    cheer: 0.5,
    alert: 1.3,
  };
  const shapeX: Partial<Record<RobotMood, number>> = { happy: 1.12, listening: 1.12, surprised: 1.25, cheer: 1.12, alert: 1.25 };
  const eyeScaleY = Animated.multiply(blink, moodT.interpolate({ inputRange: [0, 1], outputRange: [1, shapeY[current] ?? 1] }));
  const eyeScaleX = moodT.interpolate({ inputRange: [0, 1], outputRange: [1, shapeX[current] ?? 1] });
  const eyeRotL = moodT.interpolate({ inputRange: [0, 1], outputRange: ['0deg', current === 'sad' ? '-18deg' : '0deg'] });
  const eyeRotR = moodT.interpolate({ inputRange: [0, 1], outputRange: ['0deg', current === 'sad' ? '18deg' : current === 'confused' ? '-14deg' : '0deg'] });
  const mouthH = mouth.interpolate({ inputRange: [0, 1], outputRange: [s * 0.03, s * 0.12] });
  const yawnH = yawn.interpolate({ inputRange: [0, 1], outputRange: [s * 0.02, s * 0.13] });
  const shadowScale = bob.interpolate({ inputRange: [0, 1], outputRange: [1, 0.86] });
  const armRot = arm.interpolate({ inputRange: [-1, 0, 1], outputRange: ['30deg', '0deg', '-150deg'] });
  const bulbGlow = bulb.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] });
  const antennaTurn = antennaRot.interpolate({ inputRange: [-1, 1], outputRange: ['-25deg', '25deg'] });
  // olhos de desenho: coração, tonto, estrela (festa), "^ ^" (carinho), "> <" (cócegas)
  const glyphFor = (right: boolean): string | null =>
    current === 'love'
      ? '♥'
      : current === 'dizzy'
        ? '@'
        : current === 'party'
          ? '★'
          : current === 'petted'
            ? '^'
            : current === 'giggle'
              ? right
                ? '<'
                : '>'
              : null;
  const glyphEyes = glyphFor(false);

  const eye = (rot: Animated.AnimatedInterpolation<string>, right = false) => (
    <Animated.View
      style={{
        width: eyeW,
        height: eyeH,
        borderRadius: eyeW / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: glyphEyes ? 'transparent' : glow,
        shadowColor: glow,
        shadowOpacity: 0.9,
        shadowRadius: s * 0.08,
        shadowOffset: { width: 0, height: 0 },
        transform: [
          { translateX: lookX },
          { translateY: lookY },
          { scaleX: eyeScaleX },
          // confuso: um olho menor que o outro
          { scaleY: current === 'confused' && right ? Animated.multiply(eyeScaleY, 0.6) : eyeScaleY },
          { rotate: rot },
        ],
      }}
    >
      {glyphEyes ? (
        <Text style={{ color: glow, fontSize: eyeH * 1.05, lineHeight: eyeH * 1.2, fontWeight: '900', includeFontPadding: false }}>{glyphFor(right)}</Text>
      ) : (
        <View
          style={{
            position: 'absolute',
            top: eyeH * 0.16,
            left: eyeW * 0.2,
            width: eyeW * 0.34,
            height: eyeW * 0.34,
            borderRadius: eyeW,
            backgroundColor: 'rgba(235,255,250,0.85)',
          }}
        />
      )}
    </Animated.View>
  );

  // partícula que sobe e some (fx = 0..1)
  const floater = (fx: Animated.Value, glyph: string, dx: number, color: string, key: string) => (
    <Animated.Text
      key={key}
      aria-hidden
      style={[
        styles.particle,
        {
          color,
          fontSize: Math.max(9, s * 0.22),
          left: s * 0.62 + dx,
          top: antennaH * 0.6,
          opacity: fx.interpolate({ inputRange: [0, 0.15, 0.75, 1], outputRange: [0, 1, 0.8, 0] }),
          transform: [
            { translateY: fx.interpolate({ inputRange: [0, 1], outputRange: [s * 0.2, -s * 0.35] }) },
            { translateX: fx.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, s * 0.06, 0] }) },
            { scale: fx.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0.5, 1, 0.8] }) },
          ],
        },
      ]}
    >
      {glyph}
    </Animated.Text>
  );

  // ondas de som saindo das orelhas (ouvindo)
  const soundWave = (fx: Animated.Value, side: -1 | 1, key: string) => (
    <Animated.View
      key={key}
      style={{
        position: 'absolute',
        top: antennaH + headH * 0.3,
        left: side < 0 ? -s * 0.08 : undefined,
        right: side > 0 ? -s * 0.08 : undefined,
        width: s * 0.22,
        height: s * 0.36,
        borderRadius: s,
        borderColor: GLOW,
        borderLeftWidth: side < 0 ? Math.max(1.5, s * 0.03) : 0,
        borderRightWidth: side > 0 ? Math.max(1.5, s * 0.03) : 0,
        opacity: fx.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 0.8, 0] }),
        transform: [
          { translateX: fx.interpolate({ inputRange: [0, 1], outputRange: [0, side * s * 0.12] }) },
          { scale: fx.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1.15] }) },
        ],
      }}
    />
  );

  // explosão de brilhos ao comemorar
  const sparkle = (angle: number, i: number) => {
    const r = s * 0.75;
    return (
      <Animated.Text
        key={`b${i}`}
        aria-hidden
        style={[
          styles.particle,
          {
            color: current === 'party' ? CONFETTI[i % CONFETTI.length] : i % 2 ? '#ffd166' : GLOW,
            fontSize: Math.max(8, s * (current === 'party' ? 0.17 : 0.2)),
            left: s * 0.55,
            top: antennaH + headH * 0.35,
            opacity: burst.interpolate({ inputRange: [0, 0.1, 0.7, 1], outputRange: [0, 1, 1, 0] }),
            transform: [
              { translateX: burst.interpolate({ inputRange: [0, 1], outputRange: [0, Math.cos(angle) * r] }) },
              { translateY: burst.interpolate({ inputRange: [0, 1], outputRange: [0, Math.sin(angle) * r] }) },
              { scale: burst.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0.3, 1.2, 0.6] }) },
            ],
          },
        ]}
      >
        {current === 'party' ? (i % 3 === 0 ? '●' : i % 3 === 1 ? '■' : '✦') : '✦'}
      </Animated.Text>
    );
  };

  return (
    <Pressable
      onPress={interactive ? onPress : undefined}
      onLongPress={interactive ? onLongPress : undefined}
      delayLongPress={450}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      disabled={!interactive}
      accessibilityRole={interactive ? 'button' : 'image'}
      accessibilityLabel={accessibilityLabel}
      style={{ width: s * 1.25, height: total, alignItems: 'center', cursor: interactive ? 'pointer' : 'auto', userSelect: 'none', zIndex: bubble ? 30 : undefined } as object}
    >
      <View ref={ref} style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]} />
      {current === 'sleeping' ? (
        <Animated.Text
          aria-hidden
          style={[
            styles.particle,
            {
              color: dark ? '#cfc6b6' : '#8a8276',
              fontSize: Math.max(9, s * 0.24),
              right: -s * 0.05,
              top: 0,
              opacity: zzz.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 1, 0] }),
              transform: [
                { translateY: zzz.interpolate({ inputRange: [0, 1], outputRange: [s * 0.25, -s * 0.15] }) },
                { translateX: zzz.interpolate({ inputRange: [0, 1], outputRange: [0, s * 0.12] }) },
              ],
            },
          ]}
        >
          z
        </Animated.Text>
      ) : null}
      {current === 'love'
        ? [floater(fx1, '♥', -s * 0.3, LOVE, 'l1'), floater(fx2, '♥', s * 0.25, LOVE, 'l2'), floater(fx3, '♥', -s * 0.05, '#ff9cbf', 'l3')]
        : current === 'confused'
          ? [floater(fx1, '?', s * 0.3, dark ? '#ece6da' : '#2f2b27', 'c1'), floater(fx3, '?', s * 0.42, GLOW, 'c2')]
          : current === 'remembering'
            ? [floater(fx1, '✦', -s * 0.35, GLOW, 'r1'), floater(fx2, '✧', s * 0.3, '#ffd166', 'r2'), floater(fx3, '✦', 0, GLOW, 'r3')]
            : current === 'dizzy'
              ? [floater(fx1, '★', -s * 0.3, '#ffd166', 'd1'), floater(fx2, '★', s * 0.3, '#ffd166', 'd2')]
              : current === 'petted'
                ? [floater(fx1, '♥', -s * 0.3, LOVE, 'p1'), floater(fx3, '♥', s * 0.3, '#ff9cbf', 'p2')]
                : current === 'giggle'
                  ? [floater(fx1, 'he', -s * 0.4, GLOW, 'g1'), floater(fx2, 'he', s * 0.35, '#ffd166', 'g2')]
                  : current === 'cheer'
                    ? [floater(fx1, '💪', s * 0.35, GLOW, 'h1'), floater(fx3, '✦', -s * 0.3, '#ffd166', 'h2')]
                    : current === 'alert'
                      ? [floater(fx1, '!', s * 0.32, '#ffb36b', 'a1'), floater(fx3, '!', -s * 0.25, '#ffb36b', 'a2')]
                      : null}
      <Animated.View style={{ alignItems: 'center', transform: [{ translateY }, { rotate: leanRot }, { rotate: spinRot }, { scale: hover && interactive ? 1.06 : 1 }] }}>
        {current === 'listening' ? [soundWave(fx1, -1, 'w1'), soundWave(fx1, 1, 'w2'), soundWave(fx3, -1, 'w3'), soundWave(fx3, 1, 'w4')] : null}
        {/* antena */}
        <Animated.View style={{ alignItems: 'center', height: antennaH, transform: [{ translateX: headShift }] }}>
          <Animated.View style={{ alignItems: 'center', flex: 1, transform: [{ translateY: antennaH / 2 }, { rotate: antennaTurn }, { translateY: -antennaH / 2 }] }}>
            <Animated.View
              style={{
                width: s * 0.13,
                height: s * 0.13,
                borderRadius: s,
                backgroundColor: current === 'sad' ? SAD : current === 'love' ? LOVE : GLOW,
                opacity: bulbGlow,
                shadowColor: current === 'sad' ? SAD : current === 'love' ? LOVE : GLOW,
                shadowOpacity: 1,
                shadowRadius: s * 0.12,
                shadowOffset: { width: 0, height: 0 },
              }}
            />
            <View style={{ width: Math.max(2, s * 0.045), flex: 1, backgroundColor: shellShade, borderRadius: s }} />
          </Animated.View>
        </Animated.View>
        {/* cabeça */}
        <Animated.View style={{ flexDirection: 'row', alignItems: 'center', transform: [{ translateX: headShift }, { rotate: tilt }] }}>
          <View style={[styles.ear, { width: s * 0.09, height: s * 0.26, borderRadius: s * 0.04, backgroundColor: shellShade, marginRight: -s * 0.02 }]} />
          <View
            style={{
              width: s,
              height: headH,
              borderRadius: s * 0.3,
              backgroundColor: shell,
              borderBottomWidth: s * 0.04,
              borderBottomColor: shellShade,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <View
              style={{
                width: s * 0.78,
                height: headH * 0.62,
                borderRadius: s * 0.18,
                backgroundColor: VISOR,
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
              }}
            >
              <View style={{ flexDirection: 'row', gap: s * 0.17, marginTop: -s * 0.04 }}>
                {eye(eyeRotL)}
                {eye(eyeRotR, true)}
              </View>
              {/* boca */}
              {current === 'talking' ? (
                <Animated.View style={{ position: 'absolute', bottom: headH * 0.07, width: s * 0.14, height: mouthH, borderRadius: s * 0.07, backgroundColor: glow }} />
              ) : trick === 'yawn' ? (
                <Animated.View style={{ position: 'absolute', bottom: headH * 0.06, width: s * 0.12, height: yawnH, borderRadius: s * 0.07, backgroundColor: glow, opacity: 0.9 }} />
              ) : current === 'surprised' || current === 'alert' ? (
                <View
                  style={{
                    position: 'absolute',
                    bottom: headH * 0.05,
                    width: s * 0.09,
                    height: s * 0.09,
                    borderRadius: s,
                    borderWidth: Math.max(1.5, s * 0.025),
                    borderColor: glow,
                  }}
                />
              ) : current === 'sleeping' || current === 'thinking' || current === 'searching' || current === 'remembering' || current === 'typing' || current === 'dizzy' || current === 'confused' ? (
                <View
                  style={{
                    position: 'absolute',
                    bottom: headH * 0.1,
                    left: current === 'confused' ? s * 0.42 : undefined,
                    width: s * (current === 'dizzy' ? 0.14 : 0.09),
                    height: Math.max(1.5, s * 0.025),
                    borderRadius: s,
                    backgroundColor: glow,
                    opacity: 0.85,
                    transform: [{ rotate: current === 'confused' ? '-12deg' : current === 'dizzy' ? '8deg' : '0deg' }],
                  }}
                />
              ) : (
                <View
                  style={{
                    position: 'absolute',
                    bottom: current === 'sad' ? headH * 0.03 : headH * 0.06,
                    width: s * (current === 'happy' || current === 'love' || current === 'party' || current === 'giggle' || current === 'cheer' ? 0.2 : 0.16),
                    height: s * 0.08,
                    borderColor: glow,
                    borderBottomWidth: current === 'sad' ? 0 : Math.max(1.5, s * 0.03),
                    borderTopWidth: current === 'sad' ? Math.max(1.5, s * 0.03) : 0,
                    borderBottomLeftRadius: s * 0.1,
                    borderBottomRightRadius: s * 0.1,
                    borderTopLeftRadius: current === 'sad' ? s * 0.1 : 0,
                    borderTopRightRadius: current === 'sad' ? s * 0.1 : 0,
                  }}
                />
              )}
              {/* bochechas quando feliz ou apaixonado */}
              {current === 'happy' || current === 'love' || current === 'petted' || current === 'giggle' || current === 'party' ? (
                <>
                  <View style={[styles.cheek, { left: s * 0.07, bottom: headH * 0.1, width: s * 0.1, height: s * 0.05 }]} />
                  <View style={[styles.cheek, { right: s * 0.07, bottom: headH * 0.1, width: s * 0.1, height: s * 0.05 }]} />
                </>
              ) : null}
            </View>
          </View>
          <View style={[styles.ear, { width: s * 0.09, height: s * 0.26, borderRadius: s * 0.04, backgroundColor: shellShade, marginLeft: -s * 0.02 }]} />
        </Animated.View>
        {/* corpinho com braços */}
        {body ? (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: s * 0.03 }}>
            <View style={{ width: s * 0.09, height: s * 0.28, borderRadius: s, backgroundColor: shellShade, marginRight: s * 0.04, marginTop: s * 0.05, transform: [{ rotate: '14deg' }] }} />
            <View
              style={{
                width: s * 0.58,
                height: bodyH,
                borderRadius: s * 0.16,
                borderTopLeftRadius: s * 0.1,
                borderTopRightRadius: s * 0.1,
                backgroundColor: shell,
                borderBottomWidth: s * 0.035,
                borderBottomColor: shellShade,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Animated.View
                style={{
                  width: s * 0.1,
                  height: s * 0.1,
                  borderRadius: s,
                  backgroundColor: VISOR,
                  borderWidth: Math.max(1, s * 0.02),
                  borderColor: glow,
                  opacity: bulbGlow,
                }}
              />
            </View>
            {/* braço direito: acena */}
            <Animated.View
              style={{
                width: s * 0.09,
                height: s * 0.28,
                marginLeft: s * 0.04,
                marginTop: s * 0.05,
                transform: [{ translateY: -s * 0.12 }, { rotate: armRot }, { translateY: s * 0.12 }],
              }}
            >
              <View style={{ flex: 1, borderRadius: s, backgroundColor: shellShade, transform: [{ rotate: '-14deg' }] }} />
            </Animated.View>
          </View>
        ) : null}
      </Animated.View>
      {current === 'happy' ? [0, 1, 2, 3, 4, 5].map((i) => sparkle((i / 6) * Math.PI * 2 - Math.PI / 2, i)) : null}
      {current === 'party' ? Array.from({ length: 12 }, (_, i) => sparkle((i / 12) * Math.PI * 2 - Math.PI / 2, i)) : null}
      {bubble ? (
        <View
          pointerEvents="none"
          style={[
            styles.bubble,
            { top: antennaH * 0.3, left: s * 1.2, width: Math.min(200, bubble.length * 7.6 + 28), backgroundColor: colors.surface, borderColor: colors.lineStrong, shadowColor: colors.shadow },
          ]}
        >
          <Text style={[styles.bubbleText, { color: colors.ink }]} numberOfLines={2}>
            {bubble}
          </Text>
          <View style={[styles.bubbleTail, { backgroundColor: colors.surface, borderColor: colors.lineStrong }]} />
        </View>
      ) : null}
      {/* sombra no chão (ele flutua) */}
      <Animated.View
        style={{
          position: 'absolute',
          bottom: 0,
          width: s * 0.62,
          height: Math.max(3, s * 0.07),
          borderRadius: s,
          backgroundColor: dark ? 'rgba(0,0,0,0.35)' : 'rgba(11,58,64,0.14)',
          transform: [{ scaleX: shadowScale }],
        }}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  ear: {},
  cheek: { position: 'absolute', borderRadius: 99, backgroundColor: 'rgba(255,140,150,0.45)' },
  particle: { position: 'absolute', fontWeight: '700' },
  bubble: {
    position: 'absolute',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
    zIndex: 20,
  },
  bubbleText: { fontFamily: fonts.sans, fontSize: 12.5, fontWeight: '600', flexShrink: 1 },
  bubbleTail: {
    position: 'absolute',
    top: 9,
    left: -5,
    width: 9,
    height: 9,
    borderLeftWidth: 1,
    borderBottomWidth: 1,
    transform: [{ rotate: '45deg' }],
  },
});
