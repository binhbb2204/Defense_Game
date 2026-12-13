import numpy as np
def classify(pos):
    x,y,z=pos[:,0],pos[:,1],pos[:,2]; ax=np.abs(x)
    lab=np.full(len(pos),-1,np.int8)
    names=["barrel_group","wheels","front_legs","rear_trails","base_disc","cradle","upper_carriage"]
    # 0 barrel
    lab[z>0.28]=0
    # 1 wheels
    m=(lab<0)&(ax>0.115)&(ax<0.165)&(z>0.03)&(z<0.15)&(y<0.13); lab[m]=1
    # 2 front legs (forward-sideways legs, low)
    m=(lab<0)&(z>-0.02)&(ax>0.075)&(y<0.075); lab[m]=2
    # 3 rear trails
    w=0.07+0.30*np.clip(-0.10-z,0,None)
    m=(lab<0)&(z<-0.10)&(ax>w)&(y<0.075); lab[m]=3
    # 4 base disc
    d=np.hypot(x-0.0,z+0.19)
    m=(lab<0)&(d<0.11)&(y<0.06); lab[m]=4
    # 5 cradle (central box incl. recoil cylinders)
    m=(lab<0)&(ax<0.07)&(z>-0.18)&(z<=0.28)&(y>0.06); lab[m]=5
    # 6 everything else = upper carriage (columns, handwheels, sights, remaining)
    lab[lab<0]=6
    return lab,names
