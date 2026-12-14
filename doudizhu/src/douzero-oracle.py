#!/usr/bin/env python3
"""
DouZero WP/ADP Offline Win-Rate Oracle + Exact Negamax Endgame Solver (<=6 cards/player)
for Bot Studio Arena Ep.01 (Dou Di Zhu).

- Loads Apache-2.0 kwai/DouZero pretrained WP & ADP models from vendor/DouZero/baselines/
  when available (oracleSource: "douzero_wp_adp+exact_negamax").
- Falls back honestly to a deterministic heuristic MC evaluator ONLY if torch/weights
  are unavailable (oracleSource: "mc_heuristic_fallback+exact_negamax").
- Supports two CLI modes:
  1) --smoke              : runs a fast self-test on a real midgame & endgame state, prints JSON
  2) --score <in> <out>   : scores a canonical botstudio.arena-replay/1 JSON file in-place/to <out>
  3) --stdio              : reads one JSON request from stdin, writes JSON evaluation to stdout
"""

import argparse
import json
import math
import os
import sys
from collections import Counter
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DOUZERO_DIR = ROOT_DIR / "vendor" / "DouZero"
BASELINES_DIR = DOUZERO_DIR / "baselines"

if str(DOUZERO_DIR) not in sys.path:
    sys.path.insert(0, str(DOUZERO_DIR))

TORCH_AVAILABLE = False
TORCH_IMPORT_ERROR = ""
try:
    import importlib.util
    import numpy as np
    import torch
    from douzero.env.env import get_obs
    from douzero.env import move_detector as md
    from douzero.env import move_selector as ms
    from douzero.env.move_generator import MovesGener

    _models_spec = importlib.util.spec_from_file_location(
        "douzero_models_direct", str(DOUZERO_DIR / "douzero" / "dmc" / "models.py")
    )
    _models_mod = importlib.util.module_from_spec(_models_spec)
    _models_spec.loader.exec_module(_models_mod)
    model_dict = _models_mod.model_dict
    TORCH_AVAILABLE = True
except Exception as e:
    TORCH_IMPORT_ERROR = str(e)


POSITIONS = ("landlord", "landlord_down", "landlord_up")

RANK_LABEL = {
    3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9",
    10: "10", 11: "J", 12: "Q", 13: "K", 14: "A", 17: "2", 20: "小王", 30: "大王",
}


def engine_card_to_dz(card: int) -> int:
    """Map Bot Studio engine.cjs card ID (0..53) to DouZero card integer (3..14, 17, 20, 30)."""
    if card == 52:
        return 20
    if card == 53:
        return 30
    r = (card // 4) + 3
    return 17 if r == 15 else r


def engine_cards_to_dz(cards) -> list[int]:
    return sorted(engine_card_to_dz(int(c)) for c in (cards or []))


def seat_to_dz_pos(seat: int, landlord_seat: int) -> str:
    if seat == landlord_seat:
        return "landlord"
    if seat == (landlord_seat + 1) % 3:
        return "landlord_down"
    return "landlord_up"


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


class SimpleInfoSet:
    """Exact attribute-compatible InfoSet for douzero.env.env.get_obs()."""
    def __init__(
        self,
        player_position: str,
        player_hand_cards: list[int],
        other_hand_cards: list[int],
        last_move: list[int],
        last_move_dict: dict[str, list[int]],
        played_cards: dict[str, list[int]],
        num_cards_left_dict: dict[str, int],
        card_play_action_seq: list[list[int]],
        bomb_num: int,
        legal_actions: list[list[int]],
    ):
        self.player_position = player_position
        self.player_hand_cards = player_hand_cards
        self.other_hand_cards = other_hand_cards
        self.last_move = last_move
        self.last_move_dict = last_move_dict
        self.played_cards = played_cards
        self.num_cards_left_dict = num_cards_left_dict
        self.card_play_action_seq = card_play_action_seq
        self.bomb_num = min(max(int(bomb_num), 0), 14)
        self.legal_actions = legal_actions


class ExactEndgameSolver:
    """
    Exact Negamax / Alpha-Beta perfect-information endgame solver for Dou Di Zhu
    when every player holds <= 6 cards (total <= 16 cards).
    Uses DouZero's Apache-2.0 move generator & move selector for rule exactness.
    Returns (landlord_wins: bool | None, plies: int | None, nodes: int).
    """

    def __init__(self, max_nodes: int = 12000):
        self.max_nodes = max_nodes
        self.nodes = 0
        self.aborted = False
        self.tt: dict = {}

    @staticmethod
    def _next_pos(pos: str) -> str:
        if pos == "landlord":
            return "landlord_down"
        if pos == "landlord_down":
            return "landlord_up"
        return "landlord"

    @staticmethod
    def _legal_moves(hand: list[int], rival_move: list[int]) -> list[list[int]]:
        if not hand:
            return []
        mg = MovesGener(hand)
        if not rival_move:
            moves = mg.gen_moves()
            # Prefer emptying hand immediately, then longer combos, then higher cards
            moves.sort(key=lambda m: (-len(m), -sum(m)))
            return moves
        rival_info = md.get_move_type(rival_move)
        rival_type = rival_info["type"]
        rival_len = rival_info.get("len", 1)
        if rival_type == md.TYPE_5_KING_BOMB:
            return [[]]
        if rival_type == md.TYPE_1_SINGLE:
            all_m = mg.gen_type_1_single()
            moves = ms.filter_type_1_single(all_m, rival_move)
        elif rival_type == md.TYPE_2_PAIR:
            all_m = mg.gen_type_2_pair()
            moves = ms.filter_type_2_pair(all_m, rival_move)
        elif rival_type == md.TYPE_3_TRIPLE:
            all_m = mg.gen_type_3_triple()
            moves = ms.filter_type_3_triple(all_m, rival_move)
        elif rival_type == md.TYPE_4_BOMB:
            all_m = mg.gen_type_4_bomb() + mg.gen_type_5_king_bomb()
            moves = ms.filter_type_4_bomb(all_m, rival_move)
        elif rival_type == md.TYPE_6_3_1:
            moves = ms.filter_type_6_3_1(mg.gen_type_6_3_1(), rival_move)
        elif rival_type == md.TYPE_7_3_2:
            moves = ms.filter_type_7_3_2(mg.gen_type_7_3_2(), rival_move)
        elif rival_type == md.TYPE_8_SERIAL_SINGLE:
            moves = ms.filter_type_8_serial_single(mg.gen_type_8_serial_single(repeat_num=rival_len), rival_move)
        elif rival_type == md.TYPE_9_SERIAL_PAIR:
            moves = ms.filter_type_9_serial_pair(mg.gen_type_9_serial_pair(repeat_num=rival_len), rival_move)
        elif rival_type == md.TYPE_10_SERIAL_TRIPLE:
            moves = ms.filter_type_10_serial_triple(mg.gen_type_10_serial_triple(repeat_num=rival_len), rival_move)
        elif rival_type == md.TYPE_11_SERIAL_3_1:
            moves = ms.filter_type_11_SERIAL_3_1(mg.gen_type_11_serial_3_1(repeat_num=rival_len), rival_move)
        elif rival_type == md.TYPE_12_SERIAL_3_2:
            moves = ms.filter_type_12_SERIAL_3_2(mg.gen_type_12_serial_3_2(repeat_num=rival_len), rival_move)
        elif rival_type == md.TYPE_13_4_2:
            moves = ms.filter_type_13_4_2(mg.gen_type_13_4_2(), rival_move)
        elif rival_type == md.TYPE_14_4_22:
            moves = ms.filter_type_14_4_22(mg.gen_type_14_4_22(), rival_move)
        else:
            moves = []
        if rival_type not in (md.TYPE_4_BOMB, md.TYPE_5_KING_BOMB):
            moves = moves + mg.gen_type_4_bomb() + mg.gen_type_5_king_bomb()
        moves.sort(key=lambda m: (-len(m), sum(m)))
        moves.append([])  # pass
        return moves

    @staticmethod
    def _remove_cards(hand: tuple[int, ...], action: list[int]) -> tuple[int, ...]:
        if not action:
            return hand
        rem = list(hand)
        for c in action:
            rem.remove(c)
        return tuple(rem)

    def _search(
        self,
        hands: dict[str, tuple[int, ...]],
        turn: str,
        last_move: tuple[int, ...],
        last_pid: str,
        depth: int,
    ) -> tuple[bool, int]:
        """Returns (landlord_wins, plies_to_end)."""
        self.nodes += 1
        if self.nodes > self.max_nodes or depth > 24:
            self.aborted = True
            return (False, 99)

        effective_rival = () if last_pid == turn else last_move
        key = (hands["landlord"], hands["landlord_down"], hands["landlord_up"], turn, effective_rival, last_pid if effective_rival else turn)
        cached = self.tt.get(key)
        if cached is not None:
            return cached

        cur_hand = hands[turn]
        moves = self._legal_moves(list(cur_hand), list(effective_rival))
        is_landlord = turn == "landlord"

        # Immediate winning move check
        for m in moves:
            if len(m) == len(cur_hand) and len(m) > 0:
                res = (is_landlord, 1)
                self.tt[key] = res
                return res

        best_loss_plies = -1
        for m in moves:
            nxt_hands = dict(hands)
            nxt_hands[turn] = self._remove_cards(cur_hand, m)
            nxt_turn = self._next_pos(turn)
            nxt_last_move = tuple(m) if m else effective_rival
            nxt_last_pid = turn if m else (last_pid if effective_rival else turn)
            ll_wins, sub_plies = self._search(nxt_hands, nxt_turn, nxt_last_move, nxt_last_pid, depth + 1)
            if self.aborted:
                return (False, 99)
            actor_wins = ll_wins if is_landlord else (not ll_wins)
            if actor_wins:
                res = (ll_wins, sub_plies + 1)
                self.tt[key] = res
                return res
            if sub_plies + 1 > best_loss_plies:
                best_loss_plies = sub_plies + 1

        res = (not is_landlord, max(1, best_loss_plies))
        self.tt[key] = res
        return res

    def solve_action(
        self,
        hands_dict: dict[str, list[int]],
        turn: str,
        action: list[int],
        last_move: list[int],
        last_pid: str,
    ):
        """Evaluate exact forced winner after `turn` plays `action`."""
        if not TORCH_AVAILABLE:
            return None
        if max(len(h) for h in hands_dict.values()) > 6:
            return None
        if sum(len(h) for h in hands_dict.values()) > 16:
            return None

        cur_hand = tuple(sorted(hands_dict[turn]))
        if len(action) == len(cur_hand) and len(action) > 0:
            return {"winner": "landlord" if turn == "landlord" else "farmers", "plies": 1, "verified": True}

        self.nodes = 0
        self.aborted = False
        self.tt.clear()
        nxt_hands = {p: tuple(sorted(hands_dict[p])) for p in POSITIONS}
        try:
            nxt_hands[turn] = self._remove_cards(cur_hand, action)
        except ValueError:
            return None
        effective_rival = () if last_pid == turn else tuple(sorted(last_move))
        nxt_last_move = tuple(sorted(action)) if action else effective_rival
        nxt_last_pid = turn if action else (last_pid if effective_rival else turn)
        ll_wins, plies = self._search(nxt_hands, self._next_pos(turn), nxt_last_move, nxt_last_pid, 1)
        if self.aborted:
            return None
        return {
            "winner": "landlord" if ll_wins else "farmers",
            "plies": plies + 1,
            "verified": True,
        }


class DouZeroOracle:
    """Real DouZero WP + ADP neural oracle with honest fallback."""

    def __init__(self):
        self.wp_models = {}
        self.adp_models = {}
        self.mode = "mc_heuristic_fallback"
        self.load_notes = []
        self._load_models()

    def _load_models(self):
        if not TORCH_AVAILABLE:
            self.load_notes.append(f"torch unavailable: {TORCH_IMPORT_ERROR}")
            return

        wp_dir = BASELINES_DIR / "douzero_WP"
        adp_dir = BASELINES_DIR / "douzero_ADP"
        wp_ok = all((wp_dir / f"{pos}.ckpt").is_file() and (wp_dir / f"{pos}.ckpt").stat().st_size > 100_000 for pos in POSITIONS)
        adp_ok = all((adp_dir / f"{pos}.ckpt").is_file() and (adp_dir / f"{pos}.ckpt").stat().st_size > 100_000 for pos in POSITIONS)

        if wp_ok:
            for pos in POSITIONS:
                m = model_dict[pos]()
                sd = m.state_dict()
                pre = torch.load(wp_dir / f"{pos}.ckpt", map_location="cpu", weights_only=False)
                pre = {k: v for k, v in pre.items() if k in sd}
                sd.update(pre)
                m.load_state_dict(sd)
                m.eval()
                self.wp_models[pos] = m
            self.load_notes.append("loaded douzero_WP (3/3)")

        if adp_ok:
            for pos in POSITIONS:
                m = model_dict[pos]()
                sd = m.state_dict()
                pre = torch.load(adp_dir / f"{pos}.ckpt", map_location="cpu", weights_only=False)
                pre = {k: v for k, v in pre.items() if k in sd}
                sd.update(pre)
                m.load_state_dict(sd)
                m.eval()
                self.adp_models[pos] = m
            self.load_notes.append("loaded douzero_ADP (3/3)")

        if wp_ok and adp_ok:
            self.mode = "douzero_wp_adp"
        elif wp_ok:
            self.mode = "douzero_wp"
        elif adp_ok:
            self.mode = "douzero_adp"
        else:
            self.mode = "mc_heuristic_fallback"
            self.load_notes.append("pretrained ckpts missing -> honest mc_heuristic_fallback")

    def _heuristic_eval_actions(self, infoset: SimpleInfoSet) -> tuple[list[float], list[float]]:
        """Honest fallback heuristic if weights are unavailable."""
        my_n = len(infoset.player_hand_cards)
        opp_n = (
            min(infoset.num_cards_left_dict["landlord_up"], infoset.num_cards_left_dict["landlord_down"])
            if infoset.player_position == "landlord"
            else infoset.num_cards_left_dict["landlord"]
        )
        wps, adps = [], []
        for act in infoset.legal_actions:
            rem = my_n - len(act)
            if rem == 0 and len(act) > 0:
                wps.append(0.99)
                adps.append(2.0 ** min(infoset.bomb_num, 4))
                continue
            strength = sum(1 for c in infoset.player_hand_cards if c >= 17) - sum(1 for c in act if c >= 17) * 0.5
            score = (opp_n - rem) * 0.08 + strength * 0.06 + (0.04 * len(act) if act else -0.05)
            wp = 1.0 / (1.0 + math.exp(-score))
            wps.append(clamp(wp, 0.03, 0.97))
            adps.append((wp * 2.0 - 1.0) * (2.0 ** min(infoset.bomb_num, 3)))
        return wps, adps

    def evaluate_infoset(self, infoset: SimpleInfoSet) -> tuple[list[float], list[float], str]:
        """Return (actor_wp_list, actor_adp_list, eval_mode) aligned with infoset.legal_actions."""
        if not infoset.legal_actions:
            return [], [], self.mode

        if self.mode == "mc_heuristic_fallback":
            wps, adps = self._heuristic_eval_actions(infoset)
            return wps, adps, "mc_heuristic_fallback"

        obs = get_obs(infoset)
        z_batch = torch.from_numpy(obs["z_batch"]).float()
        x_batch = torch.from_numpy(obs["x_batch"]).float()
        pos = infoset.player_position

        with torch.no_grad():
            if pos in self.wp_models:
                raw_wp = self.wp_models[pos].forward(z_batch, x_batch, return_value=True)["values"].squeeze(-1).cpu().numpy()
                if raw_wp.ndim == 0:
                    raw_wp = np.array([float(raw_wp)])
                # DouZero-WP trains on +1/-1 outcomes -> map [-1, 1] linearly to [0, 1]
                actor_wps = [clamp((float(v) + 1.0) / 2.0, 0.01, 0.99) for v in raw_wp]
            else:
                actor_wps = None

            if pos in self.adp_models:
                raw_adp = self.adp_models[pos].forward(z_batch, x_batch, return_value=True)["values"].squeeze(-1).cpu().numpy()
                if raw_adp.ndim == 0:
                    raw_adp = np.array([float(raw_adp)])
                actor_adps = [round(float(v), 4) for v in raw_adp]
            else:
                actor_adps = [round((w * 2.0 - 1.0) * (2.0 ** min(infoset.bomb_num, 4)), 4) for w in actor_wps]

            if actor_wps is None:
                actor_wps = [clamp(1.0 / (1.0 + math.exp(-a)), 0.01, 0.99) for a in actor_adps]

        return actor_wps, actor_adps, self.mode


def build_candidate_tag(cand_action: dict, verdict: str, delta_wp: float, is_chosen: bool) -> str:
    p = cand_action.get("pattern", "")
    if p == "rocket":
        return "王炸强夺先手" if delta_wp >= -0.05 else "过早交王炸"
    if p == "bomb":
        return "果断炸断节奏" if delta_wp >= -0.05 else "炸弹时机偏早"
    if cand_action.get("type") == "pass":
        if verdict == "optimal":
            return "稳健过牌保大牌"
        if delta_wp <= -0.15:
            return "放手即失控场权"
        return "过牌偏保守"
    if verdict == "optimal":
        return "最优控场走牌"
    if delta_wp <= -0.15:
        return "偏离最优损胜率"
    return "次优保守方案"


def score_replay(replay: dict, oracle: DouZeroOracle) -> dict:
    """Score every play-phase turn of a canonical botstudio.arena-replay/1 JSON."""
    turns = replay.get("turns", [])
    deal = replay.get("deal", {})
    settlement = replay.get("settlement") or {}

    landlord_seat = settlement.get("landlordSeat")
    if landlord_seat is None:
        for t in turns:
            sa = t.get("stateAfter") or {}
            if sa.get("landlordSeat") is not None:
                landlord_seat = sa["landlordSeat"]
                break
    if landlord_seat is None:
        return replay

    played_cards = {p: [] for p in POSITIONS}
    last_move_dict = {p: [] for p in POSITIONS}
    action_seq: list[list[int]] = []
    bomb_num = 0
    last_nonpass_move: list[int] = []
    last_nonpass_pid: str = "landlord"

    win_prob_curve = []
    prev_landlord_wp = 0.50
    prev_landlord_adp = 0.0
    used_exact_solver = False
    solver = ExactEndgameSolver(max_nodes=12000)

    for idx, t in enumerate(turns):
        phase = t.get("phase")
        if phase != "play":
            win_prob_curve.append({
                "turn": t["turn"],
                "landlordWinProb": round(prev_landlord_wp, 4),
                "adp": round(prev_landlord_adp, 4),
                "actorSeat": t["seat"],
                "event": f"bid_{t['action'].get('amount', 0)}",
            })
            continue

        seat = t["seat"]
        pos = seat_to_dz_pos(seat, landlord_seat)
        gv = t.get("godViewBefore") or {}
        hands_raw = gv.get("hands")
        if not hands_raw or len(hands_raw) != 3:
            continue

        dz_hands = {
            seat_to_dz_pos(s_idx, landlord_seat): engine_cards_to_dz(hands_raw[s_idx])
            for s_idx in range(3)
        }
        my_hand = dz_hands[pos]
        other_hand = sorted(c for p, h in dz_hands.items() if p != pos for c in h)
        num_left = {p: max(1, len(dz_hands[p])) for p in POSITIONS}

        # Build legal actions list from turn's legalActionsSnapshot (falling back to chosen action)
        legal_snaps = t.get("legalActionsSnapshot")
        if not legal_snaps:
            legal_snaps = [t["action"]]
        legal_dz = [engine_cards_to_dz(a.get("cards", [])) for a in legal_snaps]

        # Match DouZero's exact last_move definition
        dz_last_move = [] if last_nonpass_pid == pos else list(last_nonpass_move)

        infoset = SimpleInfoSet(
            player_position=pos,
            player_hand_cards=my_hand,
            other_hand_cards=other_hand,
            last_move=dz_last_move,
            last_move_dict={p: list(last_move_dict[p]) for p in POSITIONS},
            played_cards={p: list(played_cards[p]) for p in POSITIONS},
            num_cards_left_dict=num_left,
            card_play_action_seq=list(action_seq),
            bomb_num=bomb_num,
            legal_actions=legal_dz,
        )

        actor_wps, actor_adps, eval_mode = oracle.evaluate_infoset(infoset)

        # Find chosen index & best index
        chosen_id = t["action"]["id"]
        chosen_idx = 0
        for i, a in enumerate(legal_snaps):
            if a["id"] == chosen_id:
                chosen_idx = i
                break

        # Exact endgame mate check when <= 6 cards per player
        exact_mate = None
        if max(len(h) for h in dz_hands.values()) <= 6 and sum(len(h) for h in dz_hands.values()) <= 16:
            chosen_mate = solver.solve_action(dz_hands, pos, legal_dz[chosen_idx], last_nonpass_move, last_nonpass_pid)
            if chosen_mate is not None:
                used_exact_solver = True
                exact_mate = chosen_mate
                # Override exact terminal probabilities for verified forced mates
                eval_mode = f"{eval_mode}+exact_negamax"
                actor_team = "landlord" if pos == "landlord" else "farmers"
                for i in range(min(len(legal_dz), 12)):
                    m_res = chosen_mate if i == chosen_idx else solver.solve_action(
                        dz_hands, pos, legal_dz[i], last_nonpass_move, last_nonpass_pid
                    )
                    if m_res is not None:
                        actor_wps[i] = 0.99 if m_res["winner"] == actor_team else 0.01

        best_idx = max(range(len(legal_snaps)), key=lambda i: (actor_wps[i], actor_adps[i]))
        best_actor_wp = actor_wps[best_idx]
        chosen_actor_wp = actor_wps[chosen_idx]
        chosen_actor_adp = actor_adps[chosen_idx]

        # If chosen move empties hand immediately, ground truth WP is 1.0
        if len(legal_dz[chosen_idx]) == len(my_hand) and len(my_hand) > 0:
            chosen_actor_wp = 0.995
            best_actor_wp = max(best_actor_wp, 0.995)

        blunder_delta = round(chosen_actor_wp - best_actor_wp, 4)

        ll_wp_before = prev_landlord_wp if idx > 0 else (best_actor_wp if pos == "landlord" else 1.0 - best_actor_wp)
        ll_wp_after = chosen_actor_wp if pos == "landlord" else 1.0 - chosen_actor_wp
        ll_adp_after = chosen_actor_adp if pos == "landlord" else -chosen_actor_adp

        # Select top-3 informative candidates: best, chosen (if distinct), plus strongest contrasting alternative
        ranked_indices = sorted(range(len(legal_snaps)), key=lambda i: (actor_wps[i], actor_adps[i]), reverse=True)
        picked = []
        for cand_i in [best_idx, chosen_idx]:
            if cand_i not in picked:
                picked.append(cand_i)
        # Add worst or 2nd-best for crisp visual contrast (e.g. pass vs bomb)
        pass_idx = next((i for i, a in enumerate(legal_snaps) if a.get("type") == "pass"), None)
        if pass_idx is not None and pass_idx not in picked and len(picked) < 3:
            picked.append(pass_idx)
        for cand_i in ranked_indices:
            if len(picked) >= 3:
                break
            if cand_i not in picked:
                picked.append(cand_i)
        # Sort display candidates by estWinProb descending
        picked.sort(key=lambda i: (actor_wps[i], actor_adps[i]), reverse=True)

        base_actor_wp = ll_wp_before if pos == "landlord" else 1.0 - ll_wp_before
        candidates = []
        for cand_i in picked:
            snap = legal_snaps[cand_i]
            c_wp = actor_wps[cand_i]
            c_adp = actor_adps[cand_i]
            delta_vs_before = round(c_wp - base_actor_wp, 4)
            delta_vs_best = round(c_wp - best_actor_wp, 4)
            if cand_i == best_idx:
                verdict = "optimal"
            elif delta_vs_best <= -0.15:
                verdict = "blunder"
            else:
                verdict = "suboptimal"
            candidates.append({
                "actionId": snap["id"],
                "cards": snap.get("cards", []),
                "label": snap.get("label") or snap.get("chineseLabel") or snap["id"],
                "estWinProb": round(c_wp, 4),
                "wpPct": round(c_wp * 100.0, 1),
                "adpScore": round(c_adp, 3),
                "deltaWinProb": delta_vs_before,
                "deltaVsBest": delta_vs_best,
                "verdict": verdict,
                "chosen": cand_i == chosen_idx,
                "tag": build_candidate_tag(snap, verdict, delta_vs_best, cand_i == chosen_idx),
            })

        # Compute suspect threats (unseen big cards in opponents' hands — broadcast god-view / bayesian cue)
        other_counter = Counter(other_hand)
        threats = []
        if other_counter[30]:
            threats.append("大王")
        if other_counter[20]:
            threats.append("小王")
        if other_counter[17]:
            threats.append(f"2×{other_counter[17]}")
        for rk in range(14, 2, -1):
            if other_counter[rk] == 4:
                threats.append(f"潜在{RANK_LABEL[rk]}炸")
                break

        t["oracleEval"] = {
            "mode": eval_mode,
            "landlordWinProbBefore": round(ll_wp_before, 4),
            "landlordWinProbAfter": round(ll_wp_after, 4),
            "actorWinProbBefore": round(base_actor_wp, 4),
            "actorWinProbAfter": round(chosen_actor_wp, 4),
            "adpBefore": round(prev_landlord_adp, 3),
            "adpAfter": round(ll_adp_after, 3),
            "bestActionId": legal_snaps[best_idx]["id"],
            "bestActionLabel": legal_snaps[best_idx].get("label", ""),
            "blunderDelta": blunder_delta,
            "exactMate": exact_mate,
            "forcedMatePlies": exact_mate["plies"] if exact_mate else None,
        }

        tel = t.get("telemetry") or {}
        orig_src = tel.get("telemetrySource", "model")
        tel["telemetrySource"] = "model_plus_oracle" if orig_src in ("model", "model_plus_oracle") else f"{orig_src}_plus_oracle"
        tel["suspectThreats"] = threats[:4]
        tel["candidates"] = candidates
        t["telemetry"] = tel

        p_type = t["action"].get("pattern", "")
        win_prob_curve.append({
            "turn": t["turn"],
            "landlordWinProb": round(ll_wp_after, 4),
            "adp": round(ll_adp_after, 3),
            "actorSeat": seat,
            "event": p_type if p_type in ("bomb", "rocket") else ("blunder" if blunder_delta <= -0.18 else None),
        })

        # Update rolling history for next turn
        chosen_dz = legal_dz[chosen_idx]
        action_seq.append(chosen_dz)
        last_move_dict[pos] = chosen_dz
        if chosen_dz:
            played_cards[pos].extend(chosen_dz)
            last_nonpass_move = chosen_dz
            last_nonpass_pid = pos
            if p_type in ("bomb", "rocket"):
                bomb_num += 1

        prev_landlord_wp = ll_wp_after
        prev_landlord_adp = ll_adp_after

    # Detect top 2-3 broadcast highlights ("AI 读心视角")
    highlights = select_highlights(replay)

    replay["winProbCurve"] = win_prob_curve
    replay["highlights"] = highlights
    replay.setdefault("meta", {})
    replay["meta"]["oracleSource"] = (
        f"{oracle.mode}+exact_negamax" if used_exact_solver else oracle.mode
    )
    replay["meta"]["oracleNotes"] = oracle.load_notes
    # Strip bulky legalActionsSnapshot after scoring
    for t in turns:
        t.pop("legalActionsSnapshot", None)

    return replay


def select_highlights(replay: dict) -> list[dict]:
    """Pick up to 3 highest-drama tactical X-Ray moments for broadcast AI 读心视角."""
    participants = {p["seat"]: p for p in replay.get("participants", [])}
    scored = []
    for t in replay.get("turns", []):
        if t.get("phase") != "play":
            continue
        oe = t.get("oracleEval")
        tel = t.get("telemetry") or {}
        cands = tel.get("candidates") or []
        if not oe or len(cands) < 2:
            continue

        p_type = t["action"].get("pattern", "")
        swing = abs(oe["landlordWinProbAfter"] - oe["landlordWinProbBefore"])
        blunder = abs(oe["blunderDelta"])
        has_mate = oe.get("exactMate") is not None

        score = swing * 2.5 + blunder * 3.0
        sub_kind = "big_swing"
        title_suffix = "关键胜负手推演"

        if p_type == "rocket":
            score += 1.4
            sub_kind = "rocket_clash"
            title_suffix = "王炸生死抉择"
        elif p_type == "bomb":
            score += 1.1
            sub_kind = "bomb_decision"
            title_suffix = "炸弹博弈推演"
        elif has_mate:
            score += 0.9
            sub_kind = "endgame_mate"
            title_suffix = f"残局{oe['exactMate']['plies']}步必胜线"
        elif blunder >= 0.18:
            score += 0.8
            sub_kind = "blunder_audit"
            title_suffix = "致命失误复盘"

        actor_name = participants.get(t["seat"], {}).get("displayName", f"Seat {t['seat']}")
        delta_pct = round((oe["actorWinProbAfter"] - oe["actorWinProbBefore"]) * 100.0, 1)
        blunder_pct = round(oe["blunderDelta"] * 100.0, 1)
        if oe["blunderDelta"] <= -0.18:
            verdict_badge = f"⚠ 致命恶手 ({blunder_pct:+.1f}% 胜率)"
        elif oe["blunderDelta"] >= -0.02 and (p_type in ("bomb", "rocket") or swing >= 0.12 or has_mate):
            verdict_badge = f"★ 神之一手 ({delta_pct:+.1f}% 胜率)"
        else:
            verdict_badge = f"决策评估 ({delta_pct:+.1f}% 胜率)"

        scored.append((
            score,
            t["turn"],
            {
                "id": f"hl_ddz_t{t['turn']}",
                "kind": "tactical_xray",
                "subKind": sub_kind,
                "turn": t["turn"],
                "actorSeat": t["seat"],
                "actorName": actor_name,
                "badgeText": f"AI 读心视角 · {actor_name} · {title_suffix}",
                "verdictBadge": verdict_badge,
                "actDurationsSec": [0.9, 2.1, 1.2],
            },
        ))

    scored.sort(key=lambda x: x[0], reverse=True)
    picked = []
    for _, turn_num, hl in scored:
        # Keep highlights separated by at least 4 turns
        if any(abs(turn_num - existing["turn"]) < 4 for existing in picked):
            continue
        picked.append(hl)
        if len(picked) >= 3:
            break
    picked.sort(key=lambda h: h["turn"])
    return picked


def run_smoke_test(oracle: DouZeroOracle) -> dict:
    # Realistic midgame state: landlord holds 2, 2, A, K, K, K, 9, 8, 7, 6, 5
    ll_hand = [5, 6, 7, 8, 9, 13, 13, 13, 14, 17, 17]
    down_hand = [3, 4, 4, 10, 11, 12, 14, 20]
    up_hand = [3, 6, 8, 10, 11, 12, 17, 30]
    infoset = SimpleInfoSet(
        player_position="landlord",
        player_hand_cards=ll_hand,
        other_hand_cards=sorted(down_hand + up_hand),
        last_move=[],
        last_move_dict={"landlord": [], "landlord_down": [], "landlord_up": []},
        played_cards={"landlord": [3, 3, 4, 4, 5, 5, 6, 7, 8], "landlord_down": [5, 6, 7, 8, 9, 9, 10, 11, 12], "landlord_up": [4, 7, 9, 10, 11, 12, 13, 14, 17]},
        num_cards_left_dict={"landlord": len(ll_hand), "landlord_down": len(down_hand), "landlord_up": len(up_hand)},
        card_play_action_seq=[[4], [10], [], []],
        bomb_num=0,
        legal_actions=[[5, 6, 7, 8, 9], [13, 13, 13, 5], [14], [17]],
    )
    wps, adps, mode = oracle.evaluate_infoset(infoset)

    # Exact endgame smoke test (landlord has rocket + 3, farmers have 4, 5)
    solver = ExactEndgameSolver(max_nodes=8000)
    end_hands = {"landlord": [3, 20, 30], "landlord_down": [4, 5], "landlord_up": [6, 7]}
    mate_rocket = solver.solve_action(end_hands, "landlord", [20, 30], [], "landlord")
    mate_single3 = solver.solve_action(end_hands, "landlord", [3], [], "landlord")

    return {
        "ok": True,
        "oracleMode": mode,
        "notes": oracle.load_notes,
        "midgameEvaluations": [
            {"action": act, "wp": round(w, 4), "adp": round(a, 4)}
            for act, w, a in zip(infoset.legal_actions, wps, adps)
        ],
        "endgameExactCheck": {
            "playRocket": mate_rocket,
            "playSingle3": mate_single3,
        },
    }


def main():
    parser = argparse.ArgumentParser(description="DouZero WP/ADP Oracle & Endgame Solver")
    parser.add_argument("--smoke", action="store_true", help="Run smoke test and print JSON")
    parser.add_argument("--score", nargs=2, metavar=("IN_JSON", "OUT_JSON"), help="Score a canonical replay JSON")
    parser.add_argument("--stdio", action="store_true", help="Read replay JSON from stdin and print scored JSON")
    args = parser.parse_args()

    oracle = DouZeroOracle()

    if args.smoke:
        print(json.dumps(run_smoke_test(oracle), ensure_ascii=False, indent=2))
        return

    if args.score:
        in_path, out_path = Path(args.score[0]), Path(args.score[1])
        replay = json.loads(in_path.read_text(encoding="utf-8"))
        scored = score_replay(replay, oracle)
        out_path.write_text(json.dumps(scored, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({
            "ok": True,
            "oracleSource": scored["meta"]["oracleSource"],
            "turnsScored": sum(1 for t in scored["turns"] if t.get("oracleEval")),
            "highlights": len(scored.get("highlights", [])),
            "outPath": str(out_path),
        }, ensure_ascii=False))
        return

    if args.stdio:
        replay = json.loads(sys.stdin.read())
        scored = score_replay(replay, oracle)
        sys.stdout.write(json.dumps(scored, ensure_ascii=False))
        return

    parser.print_help()


if __name__ == "__main__":
    main()
