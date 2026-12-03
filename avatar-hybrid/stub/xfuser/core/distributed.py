"""Stub of xfuser (single-GPU FlashHead runs only use these names for multi-GPU paths)."""


def get_sequence_parallel_rank():
    return 0


def get_sequence_parallel_world_size():
    return 1


def get_sp_group():
    return None
